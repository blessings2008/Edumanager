import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { Mail, ShieldCheck, Users, Check, X, RefreshCw, UserRound, Clock3, Ban, ChevronDown, Plus, Pencil, Save } from "lucide-react";
import { supabase } from "./supabase";

type IncomingInvitation = { id: string; school_id: string; school_name: string; school_number: string; email: string; role: string; status: string; expires_at: string; created_at: string };
type Person = {
  record_type: "member" | "invitation";
  id: string;
  user_id: string | null;
  email: string;
  full_name: string | null;
  role: string;
  status: string;
  created_at: string;
  expires_at: string | null;
  permissions: string[];
  access_profile_id?: string | null;
  access_profile_name?: string | null;
};
type AccessProfile = { id: string; name: string; description: string; permissions: string[]; is_system: boolean; is_active: boolean };

const ROLE_OPTIONS = [
  { value: "teacher", label: "Teacher" },
  { value: "school_staff", label: "Staff member" },
  { value: "school_admin", label: "School administrator" },
  { value: "student", label: "Student" },
  { value: "guardian", label: "Parent / guardian" },
];
const PERMISSION_LABELS: Record<string, string> = {
  "school:read": "View school",
  "school:manage": "Manage school settings",
  "users:manage": "Manage members",
  "students:read": "View student records",
  "students:write": "Manage student records",
  "attendance:read": "View attendance",
  "attendance:write": "Record attendance",
  "academics:read": "View academics",
  "academics:write": "Manage academics and marks",
  "finance:read": "View finance",
  "finance:write": "Manage finance",
  "reports:read": "View reports",
  "portal:self:read": "View own portal information",
};
const roleName = (role: string) => ROLE_OPTIONS.find(item => item.value === (role === "staff" ? "school_staff" : role))?.label ?? (role === "school_owner" ? "School owner" : role.replaceAll("_", " "));
const invitationRole = (role: string) => role === "school_staff" ? "staff" : role;
const statusTone = (status: string) => status === "active" || status === "accepted" ? "active" : status === "pending" || status === "invited" ? "planned" : "inactive";

export default function SchoolInvitations({ session, schoolId, canManage = false }: { session: Session; schoolId?: string; canManage?: boolean }) {
  const [items, setItems] = useState<Person[]>([]);
  const [incoming, setIncoming] = useState<IncomingInvitation[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("teacher");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");
  const [profiles, setProfiles] = useState<AccessProfile[]>([]);
  const [myPermissions, setMyPermissions] = useState<string[]>([]);
  const canManageMembers = myPermissions.includes("users:manage");
  const [isOwner, setIsOwner] = useState(false);
  const [editingProfile, setEditingProfile] = useState<AccessProfile | null>(null);
  const [profileName, setProfileName] = useState("");
  const [profileDescription, setProfileDescription] = useState("");
  const [profilePermissions, setProfilePermissions] = useState<string[]>([]);
  const [profileEditorOpen, setProfileEditorOpen] = useState(false);
  const permissionChoices = Object.entries(PERMISSION_LABELS).filter(([key]) => key !== "school:manage");

  const load = useCallback(async () => {
    if (!supabase || !schoolId || !canManage) return;
    setError("");
    const { data, error: loadError } = await supabase.rpc("list_school_people", { p_school_id: schoolId });
    if (loadError) { setError("School members could not be loaded. Refresh and try again."); return; }
    const people = Array.isArray(data) ? data as Person[] : [];
    setItems(people);
    const { data: permissionData, error: permissionError } = await supabase.rpc("get_my_school_permissions", { p_school_id: schoolId });
    setMyPermissions(!permissionError && Array.isArray(permissionData) ? permissionData.filter((item): item is string => typeof item === "string") : []);
    const { data: profileData, error: profileError } = await supabase.rpc("manage_school_access_profiles", { p_school_id: schoolId, p_action: "list" });
    const owner = !profileError;
    setIsOwner(owner);
    setProfiles(owner && Array.isArray(profileData) ? profileData as AccessProfile[] : []);
  }, [schoolId, canManage, session.user.id]);

  useEffect(() => {
    if (schoolId) { void load(); return; }
    if (!supabase) return;
    let active = true;
    void supabase.rpc("list_my_school_invitations").then(({ data, error: loadError }) => {
      if (!active) return;
      if (loadError) { setError("Invitations could not be loaded. Please refresh."); return; }
      setIncoming(Array.isArray(data) ? data as IncomingInvitation[] : []);
    });
    return () => { active = false; };
  }, [load, schoolId, session.user.id]);

  const members = useMemo(() => items.filter(item => item.record_type === "member"), [items]);
  const invitations = useMemo(() => items.filter(item => item.record_type === "invitation"), [items]);
  const visibleItems = useMemo(() => items.filter(item => {
    const matchesQuery = [item.full_name, item.email, item.role, item.status].filter(Boolean).join(" ").toLowerCase().includes(query.toLowerCase());
    return matchesQuery && (filter === "all" || (filter === "members" && item.record_type === "member") || (filter === "invitations" && item.record_type === "invitation") || item.status === filter);
  }), [items, query, filter]);

  async function perform(action: () => PromiseLike<{ error: { message: string } | null }>, success: string) {
    setBusy(true); setError(""); setMessage("");
    const result = await action();
    setBusy(false);
    if (result.error) { setError(result.error.message); return; }
    setMessage(success); await load();
  }

  async function respond(id: string, accept: boolean) {
    if (!supabase) return;
    setBusy(true); setError(""); setMessage("");
    const { error: responseError } = await supabase.rpc("respond_to_school_invitation", { p_invitation_id: id, p_accept: accept });
    setBusy(false);
    if (responseError) { setError(responseError.message); return; }
    setMessage(accept ? "Invitation accepted. Your school access is now active." : "Invitation declined.");
    if (accept) window.location.reload();
    else if (!schoolId && supabase) { const { data } = await supabase.rpc("list_my_school_invitations"); setIncoming(Array.isArray(data) ? data as IncomingInvitation[] : []); }
    else await load();
  }

  function openNewProfile() {
    setEditingProfile(null); setProfileName(""); setProfileDescription(""); setProfilePermissions([]);
    setProfileEditorOpen(true);
  }

  function openEditProfile(profile: AccessProfile) {
    setEditingProfile(profile); setProfileName(profile.name); setProfileDescription(profile.description);
    setProfilePermissions(profile.permissions ?? []); setProfileEditorOpen(true);
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !schoolId || !isOwner) return;
    setBusy(true); setError(""); setMessage("");
    const { error: saveError } = await supabase.rpc("manage_school_access_profiles", {
      p_school_id: schoolId, p_action: editingProfile ? "update" : "create",
      p_profile_id: editingProfile?.id ?? null, p_name: profileName.trim(),
      p_description: profileDescription.trim(), p_permissions: profilePermissions,
    });
    setBusy(false);
    if (saveError) { setError(saveError.message); return; }
    setMessage(editingProfile ? "Access profile updated. All assigned members receive the updated profile." : "Access profile created.");
    setProfileEditorOpen(false); await load();
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !schoolId || !canManage) return;
    setBusy(true); setError(""); setMessage("");
    const normalizedEmail = email.trim().toLowerCase();
    const { error: inviteError } = await supabase.rpc("create_school_invitation", { p_school_id: schoolId, p_email: normalizedEmail, p_role: invitationRole(role) });
    if (inviteError) { setBusy(false); setError(inviteError.message); return; }
    const { error: emailError } = await supabase.auth.signInWithOtp({
      email: normalizedEmail,
      options: { shouldCreateUser: true, emailRedirectTo: window.location.origin },
    });
    setBusy(false);
    if (emailError) {
      setError("The invitation is saved, but the sign-in email could not be sent. The person can create an account with this exact email and find the invitation after verification.");
      await load(); return;
    }
    setMessage("Invitation sent to " + normalizedEmail + ".");
    setEmail(""); await load();
  }

  if (!schoolId) {
    return <section className="school-invitations-panel">
      <div className="school-invitations-heading"><span className="school-invitations-icon"><Mail size={18} /></span><div><strong>Your school invitations</strong><small>Invitations sent to {session.user.email}</small></div></div>
      {error && <div className="invitation-error">{error}</div>}
      {message && <div className="invitation-message">{message}</div>}
      {!incoming.some(item => item.status === "pending") && !error && <p className="school-invitations-empty">No pending school invitations were found for this account. You can still register your own school below.</p>}
      {incoming.filter(item => item.status === "pending").map(item => <div className="school-invitation-row" key={item.id}>
        <div><strong>{item.school_name}</strong><small>School No. {item.school_number} · {roleName(item.role)} · Expires {new Date(item.expires_at).toLocaleDateString()}</small></div>
        <button type="button" disabled={busy} onClick={() => respond(item.id, true)}><Check size={15} /> Accept</button>
        <button type="button" className="invitation-decline" disabled={busy} onClick={() => respond(item.id, false)}><X size={15} /> Decline</button>
      </div>)}
    </section>;
  }

  if (!canManage) return null;

  return <div className="school-people-page">
    {canManageMembers && <section className="school-invitations-panel">
      <div className="school-invitations-heading"><span className="school-invitations-icon"><Users size={18} /></span><div><strong>Invite school members</strong><small>Invite people and assign their initial school role.</small></div></div>
      {message && <div className="invitation-message">{message}</div>}
      {error && <div className="invitation-error">{error}</div>}
      <form className="school-invite-form" onSubmit={invite}>
        <label>Email address<input type="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="teacher@example.com" /></label>
        <label>School role<select value={role} onChange={e => setRole(e.target.value)}>{ROLE_OPTIONS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
        <button className="workspace-primary" type="submit" disabled={busy}>{busy ? "Sending invitation…" : "Send invitation"} <Mail size={16} /></button>
      </form>
      <p className="invitation-footnote"><ShieldCheck size={14} /> Access activates only after the invited person verifies their email and accepts. Owners cannot be reassigned here.</p>
    </section>}

    {isOwner && <section className="school-invitations-panel access-profiles-panel">
      <div className="school-people-heading">
        <div className="school-invitations-heading"><span className="school-invitations-icon"><ShieldCheck size={18}/></span><div><strong>Access profiles</strong><small>Reusable permission sets for this school. Changes apply to everyone assigned that profile.</small></div></div>
        <button className="workspace-primary" type="button" onClick={openNewProfile}><Plus size={15}/> Create profile</button>
      </div>
      <div className="access-profile-grid">{profiles.map(profile => <article className="access-profile-card" key={profile.id}>
        <div><strong>{profile.name}</strong>{profile.is_system && <span className="access-profile-tag">Built-in</span>}</div>
        <p>{profile.description}</p>
        <small>{(profile.permissions ?? []).length} permissions · {items.filter(person => person.record_type === "member" && person.access_profile_id === profile.id && person.status === "active").length} active assignments</small>
        {!profile.is_system && <div className="access-profile-actions">
          <button type="button" className="people-refresh" onClick={() => openEditProfile(profile)}><Pencil size={14}/> Edit profile</button>
          <button type="button" className="people-revoke-invite" disabled={busy || items.some(person => person.record_type === "member" && person.access_profile_id === profile.id && person.status === "active")} onClick={() => void perform(() => supabase!.rpc("manage_school_access_profiles", {p_school_id:schoolId,p_action:"deactivate",p_profile_id:profile.id}), "Access profile deactivated.")}>Deactivate</button>
        </div>}
      </article>)}</div>
      {profileEditorOpen && <form className="access-profile-editor" onSubmit={saveProfile}>
        <div><strong>{editingProfile ? "Edit access profile" : "Create access profile"}</strong><small>Choose exactly what members assigned this profile can access.</small></div>
        <label>Profile name<input required minLength={2} maxLength={60} value={profileName} onChange={event => setProfileName(event.target.value)} placeholder="e.g. Exams Officer"/></label>
        <label>Description<input maxLength={180} value={profileDescription} onChange={event => setProfileDescription(event.target.value)} placeholder="What this profile is used for"/></label>
        <div className="access-profile-permissions"><strong>Permissions</strong>{permissionChoices.map(([key,label]) => <label key={key}><input type="checkbox" checked={profilePermissions.includes(key)} onChange={event => setProfilePermissions(current => event.target.checked ? [...current,key] : current.filter(item => item !== key))}/><span>{label}</span></label>)}</div>
        <p className="invitation-footnote">Profiles can only reduce a member's role permissions. School ownership and school settings authority cannot be granted through a profile.</p>
        <div className="access-profile-actions"><button className="workspace-primary" type="submit" disabled={busy}><Save size={15}/> {busy ? "Saving…" : "Save profile"}</button><button type="button" className="people-refresh" onClick={() => setProfileEditorOpen(false)}>Cancel</button></div>
      </form>}
    </section>}

    <section className="school-invitations-panel">
      <div className="school-people-heading">
        <div><div className="school-invitations-heading"><span className="school-invitations-icon"><UserRound size={18} /></span><div><strong>People & access</strong><small>Current members, pending invitations and their role privileges.</small></div></div></div>
        <button className="people-refresh" type="button" onClick={() => void load()} disabled={busy}><RefreshCw size={15} /> Refresh</button>
      </div>
      <div className="school-people-stats">
        <div><strong>{members.length}</strong><span>Memberships</span></div>
        <div><strong>{members.filter(item => item.status === "active").length}</strong><span>Active</span></div>
        <div><strong>{invitations.filter(item => item.status === "pending").length}</strong><span>Pending invites</span></div>
        <div><strong>{members.filter(item => item.status === "suspended").length}</strong><span>Suspended</span></div>
      </div>
      <div className="school-people-toolbar">
        <input aria-label="Search people" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search by name, email or role…" />
        <select aria-label="Filter people" value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="all">Everyone</option><option value="members">Members</option><option value="invitations">Invitations</option><option value="active">Active</option><option value="pending">Pending</option><option value="suspended">Suspended</option><option value="revoked">Revoked</option><option value="expired">Expired</option>
        </select>
      </div>
      {error && <div className="invitation-error">{error}</div>}
      {visibleItems.length === 0 ? <p className="school-invitations-empty">{items.length ? "No people match this search or filter." : "No members or invitations have been added to this school yet."}</p> :
        <div className="school-people-list">{visibleItems.map(person => <article className="school-person" key={person.record_type + person.id}>
          <div className="school-person-main">
            <span className="school-person-avatar">{(person.full_name?.[0] ?? person.email[0] ?? "U").toUpperCase()}</span>
            <div className="school-person-identity"><strong>{person.full_name || person.email}</strong><small>{person.email}</small><div className="school-person-meta"><span>{roleName(person.role)}</span><span className={"record-status status-" + statusTone(person.status)}>{person.status}</span>{person.record_type === "invitation" && person.expires_at && <span>Expires {new Date(person.expires_at).toLocaleDateString()}</span>}</div></div>
          </div>
          <button className="school-person-expand" type="button" onClick={() => setExpanded(expanded === person.id ? null : person.id)} aria-expanded={expanded === person.id}><span>Privileges & actions</span><ChevronDown size={16}/></button>
          {expanded === person.id && <div className="school-person-details">
            <div><strong>Assigned role</strong><span>{roleName(person.role)}</span></div>
            <div><strong>Access profile</strong><span>{person.access_profile_name || "Role default permissions"}</span></div>
            <div><strong>Access status</strong><span>{person.status}</span></div>
            <div className="school-permissions"><strong>Effective privileges</strong><ul>{(person.permissions ?? []).map(permission => <li key={permission}><Check size={13}/>{PERMISSION_LABELS[permission] ?? permission}</li>)}</ul></div>
            {person.record_type === "member" && person.role !== "school_owner" && isOwner && <label className="access-profile-assignment">Access profile<select value={person.access_profile_id ?? ""} disabled={busy} onChange={event => void perform(() => supabase!.rpc("manage_school_access_profiles", {p_school_id:schoolId,p_action:"assign",p_profile_id:event.target.value || null,p_membership_id:person.id}), "Access profile assigned.")}><option value="">Use role default permissions</option>{profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select></label>}
            {person.record_type === "member" && person.role !== "school_owner" && canManageMembers && <div className="school-person-actions">
              <label>Change role<select value={person.role} disabled={busy} onChange={event => void perform(() => supabase!.rpc("update_school_member_role", {p_school_id:schoolId,p_membership_id:person.id,p_role:event.target.value}), "Member role updated.")}>{ROLE_OPTIONS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
              <label>Membership status<select value={person.status} disabled={busy} onChange={event => void perform(() => supabase!.rpc("update_school_member_status", {p_school_id:schoolId,p_membership_id:person.id,p_status:event.target.value}), "Membership status updated.")}><option value="active">Active</option><option value="suspended">Suspended</option><option value="revoked">Revoked</option></select></label>
            </div>}
            {person.record_type === "invitation" && person.status === "pending" && canManageMembers && <button className="people-revoke-invite" type="button" disabled={busy} onClick={() => void perform(() => supabase!.rpc("revoke_school_invitation", {p_school_id:schoolId,p_invitation_id:person.id}), "Invitation revoked.")}><Ban size={14}/> Revoke invitation</button>}
            {person.record_type === "member" && <small className="school-person-joined"><Clock3 size={13}/> Joined {new Date(person.created_at).toLocaleDateString()}</small>}
          </div>}
        </article>)}</div>
      }
      <p className="invitation-footnote"><ShieldCheck size={14}/> Privileges shown are the member's effective permissions after applying their access profile and role limits. School owners retain protected ownership permissions; profile management is owner-only.</p>
    </section>
  </div>;
}
