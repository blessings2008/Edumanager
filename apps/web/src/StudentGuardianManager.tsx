import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Plus, Save, Trash2, Users } from "lucide-react";
import { supabase } from "./supabase";

type GuardianDraft = {
  guardian_id?: string;
  full_name: string;
  phone: string;
  email: string;
  relationship: string;
  is_primary: boolean;
  can_receive_sms: boolean;
};
type Props = {
  studentId: string;
  schoolId: string;
  guardians: Record<string, unknown>[];
  canEdit: boolean;
  onSaved: () => void;
};
function fromRows(rows: Record<string, unknown>[]): GuardianDraft[] {
  return rows.map((row) => ({
    guardian_id: String(row.guardian_id ?? ""),
    full_name: String(row.full_name ?? ""),
    phone: String(row.phone ?? ""),
    email: String(row.email ?? ""),
    relationship: String(row.relationship ?? "Parent/Guardian"),
    is_primary: row.is_primary === true,
    can_receive_sms: row.can_receive_sms === true,
  }));
}
export default function StudentGuardianManager({ studentId, schoolId, guardians, canEdit, onSaved }: Props) {
  const [rows, setRows] = useState<GuardianDraft[]>(() => fromRows(guardians));
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (!editing) setRows(fromRows(guardians)); }, [guardians, editing]);

  function update(index: number, patch: Partial<GuardianDraft>) {
    setRows((current) => current.map((row, i) => ({
      ...row, ...(patch.is_primary ? { is_primary: false } : {}), ...(i === index ? patch : {}),
    })));
  }
  function add() {
    setRows((current) => [...current, {
      full_name: "", phone: "", email: "", relationship: "Parent/Guardian",
      is_primary: current.length === 0, can_receive_sms: false,
    }]);
  }
  function remove(index: number) {
    setRows((current) => {
      const next = current.filter((_, i) => i !== index);
      if (next.length && !next.some((row) => row.is_primary)) next[0] = { ...next[0], is_primary: true };
      return next;
    });
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !canEdit) return;
    if (rows.length && !rows.some((row) => row.is_primary)) {
      setError("Select one primary parent or guardian."); return;
    }
    if (rows.some((row) => !row.full_name.trim() || !row.relationship.trim())) {
      setError("Every guardian needs a name and relationship."); return;
    }
    setSaving(true); setError("");
    const payload = rows.map((row) => ({
      guardian_id: row.guardian_id || null,
      full_name: row.full_name.trim(),
      phone: row.phone.trim() || null,
      email: row.email.trim() || null,
      relationship: row.relationship.trim(),
      is_primary: row.is_primary,
      can_receive_sms: row.can_receive_sms,
    }));
    const { error: saveError } = await supabase.rpc("save_student_guardians", {
      p_school_id: schoolId, p_student_id: studentId, p_guardians: payload,
    });
    setSaving(false);
    if (saveError) {
      setError(saveError.message.includes("permission")
        ? "You do not have permission to manage this student's guardians."
        : "Guardian details could not be saved. Check the details and try again.");
      return;
    }
    setEditing(false);
    onSaved();
  }

  return <section className="student-placement-panel student-guardian-manager">
    <div><h3><Users size={16}/> Guardian records</h3><p>Maintain parent and emergency contacts. Removing a guardian also revokes that guardian’s active parent-portal access for this student.</p></div>
    {editing ? <form onSubmit={save}>
      {rows.map((row, index) => <div className="student-guardian-card" key={row.guardian_id || `new-${index}`}>
        <div className="workspace-form-row">
          <label>Full name *<input required maxLength={120} value={row.full_name} onChange={(event) => update(index, { full_name: event.target.value })}/></label>
          <label>Relationship *<input required maxLength={60} value={row.relationship} onChange={(event) => update(index, { relationship: event.target.value })}/></label>
        </div>
        <div className="workspace-form-row">
          <label>Phone<input type="tel" maxLength={40} value={row.phone} onChange={(event) => update(index, { phone: event.target.value })}/></label>
          <label>Email<input type="email" maxLength={254} value={row.email} onChange={(event) => update(index, { email: event.target.value })}/></label>
        </div>
        <div className="workspace-form-row guardian-manager-options">
          <label><input type="radio" name="primary_guardian" checked={row.is_primary} onChange={() => update(index, { is_primary: true })}/> Primary guardian</label>
          <label><input type="checkbox" checked={row.can_receive_sms} onChange={(event) => update(index, { can_receive_sms: event.target.checked })}/> Consent to SMS alerts</label>
          <button type="button" className="workspace-secondary" onClick={() => remove(index)}><Trash2 size={14}/> Remove</button>
        </div>
      </div>)}
      <div className="workspace-modal-actions">
        <button type="button" className="workspace-secondary" onClick={add}><Plus size={14}/> Add guardian</button>
        <button type="button" className="workspace-secondary" onClick={() => { setEditing(false); setError(""); }}>Cancel</button>
        <button type="submit" className="workspace-primary" disabled={saving}>{saving ? "Saving…" : <><Save size={14}/> Save guardians</>}</button>
      </div>
    </form> : <div className="workspace-modal-actions">
      <span>{guardians.length} contact{guardians.length === 1 ? "" : "s"} recorded</span>
      {canEdit && <button type="button" className="workspace-primary compact" onClick={() => setEditing(true)}>Manage guardians</button>}
    </div>}
    {error && <div className="workspace-form-error" role="alert">{error}</div>}
  </section>;
}
