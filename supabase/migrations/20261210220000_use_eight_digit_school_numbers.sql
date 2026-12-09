-- Keep newly registered schools consistent with existing eight-digit random codes.
create or replace function public.assign_school_number()
returns trigger
language plpgsql
security definer
set search_path = public, extensions, private, pg_temp
as $function$
declare
  candidate text;
begin
  if new.school_number is null or btrim(new.school_number)='' then
    loop
      candidate := private.random_numeric_code(8);
      exit when not exists(select 1 from public.schools s where s.school_number=candidate);
    end loop;
    new.school_number := candidate;
  end if;
  return new;
end;
$function$;
revoke all on function public.assign_school_number() from public,anon,authenticated,service_role;
