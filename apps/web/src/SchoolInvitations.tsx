import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { Session } from "@supabase/supabase-js";
import { Mail, ShieldCheck, Users, Check, X } from "lucide-react";
import { supabase } from "./supabase";

type Invitation = { id: string; school_id: string; school_name: string; school_number: string; email: string; role: string; status: string; expires_at: string; created_at: string };

export default function SchoolInvitations({ session, schoolId, canManage = false }: { session: Session; schoolId?: string; canManage?: boolean }) {
  const [items, setItems] = useState<Invitation[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("teacher");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function load() {
    if (!supabase || schoolId) return;
    const { data, error: loadError } = await supabase.rpc("list_my_school_invitations");
    if (loadError) { setError("Invitations could not be loaded. Please refresh."); return; }
    setItems(Array.isArray(data) ? data as Invitation[] : []);
  }
  useEffect(() => { void load(); }, [session.user.id, schoolId]);

  async function respond(id: string, accept: boolean) {
    if (!supabase) return;
    setBusy(true); setError(""); setMessage("");
    const { error: responseError } = await supabase.rpc("respond_to_school_invitation", { p_invitation_id: id, p_accept: accept });
    setBusy(false);
    if (responseError) { setError(responseError.message); return; }
    setMessage(accept ? "Invitation accepted. Your school access is now active." : "Invitation declined.");
    await load();
    if (accept) window.location.reload();
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !schoolId || !canManage) return;
    setBusy(true); setError(""); setMessage("");
    const { error: inviteError } = await supabase.rpc("create_school_invitation", { p_school_id: schoolId, p_email: email.trim().toLowerCase(), p_role: role });
    if (inviteError) { setBusy(false); setError(inviteError.message); return; }
    const { error: emailError } = await supabase.auth.signInWithOtp({
      email: email.trim().toLowerCase(),
      options: { shouldCreateUser: true, emailRedirectTo: window.location.origin },
    });
    setBusy(false);
    if (emailError) {
      setError("The invitation was saved, but the sign-in email could not be sent. Ask the person to create an account with this exact email; the invitation will appear after verification.");
      return;
    }
    setMessage("Invitation created and an EduManager sign-in link has been sent to " + email.trim().toLowerCase() + ".");
    setEmail("");
  }

  if (schoolId && canManage) return <section className="school-invitations-panel">
    <div className="school-invitations-heading"><span className="school-invitations-icon"><Users size={18} /></span><div><strong>Invite school members</strong><small>Give teachers and staff access to this school.</small></div></div>
    {message && <div className="invitation-message">{message}</div>}
    {error && <div className="invitation-error">{error}</div>}
    <form className="school-invite-form" onSubmit={invite}>
      <label>Email address<input type="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="teacher@example.com" /></label>
      <label>School role<select value={role} onChange={e => setRole(e.target.value)}><option value="teacher">Teacher</option><option value="staff">Staff member</option><option value="school_admin">School administrator</option><option value="student">Student</option><option value="guardian">Parent / guardian</option></select></label>
      <button className="workspace-primary" type="submit" disabled={busy}>{busy ? "Sending invitation…" : "Send invitation"} <Mail size={16} /></button>
    </form>
    <p className="invitation-footnote"><ShieldCheck size={14} /> Access is activated only after the invited person verifies their email and accepts.</p>
  </section>;

  if (schoolId) return null;
  return <section className="school-invitations-panel">
    <div className="school-invitations-heading"><span className="school-invitations-icon"><Mail size={18} /></span><div><strong>Your school invitations</strong><small>Invitations sent to {session.user.email}</small></div></div>
    {error && <div className="invitation-error">{error}</div>}
    {message && <div className="invitation-message">{message}</div>}
    {!items.length && !error && <p className="school-invitations-empty">No pending school invitations were found for this email. You can still register your own school below.</p>}
    {items.filter(item => item.status === "pending").map(item => <div className="school-invitation-row" key={item.id}>
      <div><strong>{item.school_name}</strong><small>School No. {item.school_number} · {item.role.replaceAll("_", " ")} · Expires {new Date(item.expires_at).toLocaleDateString()}</small></div>
      <button type="button" disabled={busy} onClick={() => respond(item.id, true)}><Check size={15} /> Accept</button>
      <button type="button" className="invitation-decline" disabled={busy} onClick={() => respond(item.id, false)}><X size={15} /> Decline</button>
    </div>)}
    {items.some(item => item.status === "accepted") && <p className="invitation-footnote">You have accepted a school invitation. Refreshing your account access…</p>}
  </section>;
}
