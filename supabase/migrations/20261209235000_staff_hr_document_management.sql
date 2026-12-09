-- Private, school-scoped staff document storage.
-- Documents are accessible only to school users with users:manage permission.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'staff-hr-documents',
  'staff-hr-documents',
  false,
  10485760,
  array[
    'application/pdf',
    'image/jpeg',
    'image/png',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ]::text[]
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

create table public.school_staff_documents (
  id uuid primary key,
  school_id uuid not null,
  membership_id uuid not null,
  document_name text not null check (length(btrim(document_name)) between 1 and 180),
  document_type text not null check (document_type in (
    'contract','appointment_letter','qualification','identification','other'
  )),
  content_type text not null check (content_type in (
    'application/pdf','image/jpeg','image/png','application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  )),
  file_size bigint not null check (file_size between 1 and 10485760),
  storage_path text not null unique,
  uploaded_by uuid not null references public.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint school_staff_documents_membership_same_school_fk
    foreign key (membership_id,school_id)
    references public.school_memberships(id,school_id) on delete restrict
);
create index school_staff_documents_staff_idx
  on public.school_staff_documents(school_id,membership_id,created_at desc);

alter table public.school_staff_documents enable row level security;
revoke all on public.school_staff_documents from public,anon,authenticated,service_role;

create or replace function private.can_manage_staff_document_object(p_name text)
returns boolean
language plpgsql
stable
security definer
set search_path to pg_catalog,public,private,storage,pg_temp
as $function$
declare
  folders text[];
  target_school_id uuid;
  target_membership_id uuid;
begin
  if auth.uid() is null or p_name is null then return false; end if;
  folders := storage.foldername(p_name);
  if coalesce(array_length(folders,1),0) <> 2 then return false; end if;
  begin
    target_school_id := folders[1]::uuid;
    target_membership_id := folders[2]::uuid;
  exception when invalid_text_representation then
    return false;
  end;
  return private.has_school_permission(target_school_id,'users:manage')
    and exists (
      select 1 from public.school_memberships m
      where m.id=target_membership_id
        and m.school_id=target_school_id
        and m.role in ('school_owner','school_admin','teacher','school_staff','staff')
    );
end;
$function$;
revoke all on function private.can_manage_staff_document_object(text) from public,anon;
grant execute on function private.can_manage_staff_document_object(text) to authenticated;

create policy "School managers can view staff HR documents"
on storage.objects for select to authenticated
using (
  bucket_id='staff-hr-documents'
  and private.can_manage_staff_document_object(name)
);
create policy "School managers can upload staff HR documents"
on storage.objects for insert to authenticated
with check (
  bucket_id='staff-hr-documents'
  and private.can_manage_staff_document_object(name)
);
create policy "School managers can delete staff HR documents"
on storage.objects for delete to authenticated
using (
  bucket_id='staff-hr-documents'
  and private.can_manage_staff_document_object(name)
);

create or replace function public.get_school_staff_documents(
  p_school_id uuid,
  p_membership_id uuid
)
returns table (
  document_id uuid,
  document_name text,
  document_type text,
  content_type text,
  file_size bigint,
  uploaded_by_name text,
  created_at timestamptz,
  storage_path text
)
language plpgsql
stable
security definer
set search_path to public,private,pg_temp
as $function$
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to view staff documents';
  end if;
  if not exists (
    select 1 from public.school_memberships m
    where m.id=p_membership_id and m.school_id=p_school_id
      and m.role in ('school_owner','school_admin','teacher','school_staff','staff')
  ) then raise exception 'Staff member was not found in this school'; end if;

  return query
  select d.id,d.document_name,d.document_type,d.content_type,d.file_size,
    u.full_name,d.created_at,d.storage_path
  from public.school_staff_documents d
  join public.users u on u.id=d.uploaded_by
  where d.school_id=p_school_id and d.membership_id=p_membership_id
  order by d.created_at desc;
end;
$function$;

create or replace function public.register_school_staff_document(
  p_document_id uuid,
  p_school_id uuid,
  p_membership_id uuid,
  p_document_name text,
  p_document_type text,
  p_content_type text,
  p_file_size bigint,
  p_storage_path text
)
returns uuid
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  clean_name text:=nullif(btrim(coalesce(p_document_name,'')),'');
  expected_extension text;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to upload staff documents';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  if actor_id is null then raise exception 'An active school user is required'; end if;
  if not exists (
    select 1 from public.school_memberships m
    where m.id=p_membership_id and m.school_id=p_school_id
      and m.role in ('school_owner','school_admin','teacher','school_staff','staff')
  ) then raise exception 'Staff member was not found in this school'; end if;
  if clean_name is null or length(clean_name)>180 then
    raise exception 'Document name must be between 1 and 180 characters';
  end if;
  if p_document_type not in ('contract','appointment_letter','qualification','identification','other') then
    raise exception 'Select a valid document category';
  end if;
  expected_extension := case p_content_type
    when 'application/pdf' then 'pdf'
    when 'image/jpeg' then 'jpg'
    when 'image/png' then 'png'
    when 'application/msword' then 'doc'
    when 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' then 'docx'
    else null
  end;
  if expected_extension is null or p_file_size is null or p_file_size<1 or p_file_size>10485760 then
    raise exception 'Unsupported document type or file size';
  end if;
  if p_storage_path <> p_school_id::text||'/'||p_membership_id::text||'/'||p_document_id::text||'.'||expected_extension then
    raise exception 'Invalid staff document storage path';
  end if;
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id='staff-hr-documents' and o.name=p_storage_path
  ) then raise exception 'Uploaded document was not found in private storage'; end if;

  insert into public.school_staff_documents(
    id,school_id,membership_id,document_name,document_type,content_type,file_size,storage_path,uploaded_by
  ) values (
    p_document_id,p_school_id,p_membership_id,clean_name,p_document_type,p_content_type,p_file_size,p_storage_path,actor_id
  );

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.document.uploaded','school_staff_document',p_document_id,
    jsonb_build_object('membership_id',p_membership_id,'document_type',p_document_type,'file_size',p_file_size));
  return p_document_id;
end;
$function$;

create or replace function public.delete_school_staff_document(
  p_school_id uuid,
  p_document_id uuid
)
returns text
language plpgsql
security definer
set search_path to public,private,pg_temp
as $function$
declare
  actor_id uuid;
  deleted_path text;
begin
  if auth.uid() is null or not private.has_school_permission(p_school_id,'users:manage') then
    raise exception 'You do not have permission to delete staff documents';
  end if;
  select u.id into actor_id from public.users u
  where u.auth_user_id=auth.uid() and u.status='active';
  delete from public.school_staff_documents d
  where d.id=p_document_id and d.school_id=p_school_id
  returning d.storage_path into deleted_path;
  if deleted_path is null then raise exception 'Staff document was not found'; end if;

  insert into public.audit_events(school_id,actor_user_id,action,entity_type,entity_id,metadata)
  values(p_school_id,actor_id,'school.staff.document.deleted','school_staff_document',p_document_id,'{}'::jsonb);
  return deleted_path;
end;
$function$;

revoke all on function public.get_school_staff_documents(uuid,uuid) from public,anon;
revoke all on function public.register_school_staff_document(uuid,uuid,uuid,text,text,text,bigint,text) from public,anon;
revoke all on function public.delete_school_staff_document(uuid,uuid) from public,anon;
grant execute on function public.get_school_staff_documents(uuid,uuid) to authenticated;
grant execute on function public.register_school_staff_document(uuid,uuid,uuid,text,text,text,bigint,text) to authenticated;
grant execute on function public.delete_school_staff_document(uuid,uuid) to authenticated;
