import { useCallback, useEffect, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import type { FormEvent } from "react";
import { Check, LoaderCircle, Plus, RefreshCw, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { supabase } from "./supabase";
import "./staff-leave-balances.css";
import { Select } from "./SearchableSelect";

type StaffOption = { membership_id: string; full_name: string; employee_number: string | null };
type Policy = {
  leave_type: string; is_active: boolean; is_paid: boolean; annual_entitlement: number;
  accrual_method: string; count_weekends: boolean; carry_forward_limit: number;
  carry_forward_expiry_months: number; allow_negative_balance: boolean;
  year_start_month: number; year_start_day: number;
};
type Balance = {
  membership_id?: string; staff_name?: string; employee_number?: string | null; leave_type: string;
  leave_year_start: string; annual_entitlement: number; earned: number; adjustments: number;
  used: number; pending: number; available: number; accrual_method: string;
};
const types = [
  ["annual", "Annual leave"], ["sick", "Sick leave"], ["compassionate", "Compassionate leave"], ["unpaid", "Unpaid leave"],
  ["maternity", "Maternity leave"], ["paternity", "Paternity leave"], ["other", "Other leave"],
];
const initialPolicy = (): Policy => ({
  leave_type: "annual", is_active: true, is_paid: true, annual_entitlement: 0,
  accrual_method: "upfront", count_weekends: false, carry_forward_limit: 0,
  carry_forward_expiry_months: 0, allow_negative_balance: false,
  year_start_month: 1, year_start_day: 1,
});
const label = (value: string) => types.find(([key]) => key === value)?.[1] ?? value;
const amount = (value: number) => Number(value ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 });

export default function StaffLeaveBalances({ schoolId, staff, canManage, onNotify }: {
  schoolId: string; staff: StaffOption[]; canManage: boolean; onNotify: (message: string) => void;
}) {
  const [balances, setBalances] = useState<Balance[]>([]);
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [policy, setPolicy] = useState<Policy>(initialPolicy());
  const [selectedType, setSelectedType] = useState("annual");
  const [showPolicy, setShowPolicy] = useState(false);
  const [showAdjustment, setShowAdjustment] = useState(false);
  const [adjustment, setAdjustment] = useState({ membership_id: "", leave_type: "annual", quantity: "", reason: "" });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!supabase) return;
    setLoading(true); setError("");
    const results = await Promise.all([
      canManage
        ? supabase.rpc("get_school_staff_leave_balances", { p_school_id: schoolId })
        : supabase.rpc("get_my_staff_leave_balances", { p_school_id: schoolId }),
      canManage ? supabase.rpc("get_school_staff_leave_policies", { p_school_id: schoolId }) : Promise.resolve({ data: [], error: null }),
    ]);
    if (results[0].error || results[1].error) {
      setError(results[0].error?.message || results[1].error?.message || "Leave balances could not be loaded.");
      setBalances([]); setPolicies([]);
    } else {
      setBalances((results[0].data ?? []) as Balance[]);
      setPolicies((results[1].data ?? []) as Policy[]);
    }
    setLoading(false);
  }, [schoolId, canManage]);

  useEffect(() => { void load(); }, [load]);

  const selectPolicy = (type: string) => {
    setSelectedType(type);
    const found = policies.find((item) => item.leave_type === type);
    setPolicy(found ? { ...found } : { ...initialPolicy(), leave_type: type, is_paid: type !== "unpaid" });
    setError("");
  };

  const savePolicy = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || !canManage) return;
    setSaving(true); setError("");
    const { error: saveError } = await supabase.rpc("save_school_staff_leave_policy", {
      p_school_id: schoolId, p_leave_type: policy.leave_type, p_is_active: policy.is_active,
      p_is_paid: policy.is_paid, p_annual_entitlement: policy.is_paid ? Number(policy.annual_entitlement) : 0,
      p_accrual_method: policy.accrual_method, p_count_weekends: policy.count_weekends,
      p_carry_forward_limit: Number(policy.carry_forward_limit),
      p_carry_forward_expiry_months: Number(policy.carry_forward_expiry_months),
      p_allow_negative_balance: policy.allow_negative_balance,
      p_year_start_month: Number(policy.year_start_month), p_year_start_day: Number(policy.year_start_day),
    });
    setSaving(false);
    if (saveError) { setError(saveError.message); return; }
    onNotify("Leave policy saved.");
    setShowPolicy(false);
    await load();
  };

  const saveAdjustment = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || !canManage) return;
    setSaving(true); setError("");
    const { error: adjustError } = await supabase.rpc("adjust_school_staff_leave_balance", {
      p_school_id: schoolId, p_membership_id: adjustment.membership_id,
      p_leave_type: adjustment.leave_type, p_quantity: Number(adjustment.quantity), p_reason: adjustment.reason.trim(),
    });
    setSaving(false);
    if (adjustError) { setError(adjustError.message); return; }
    onNotify("Leave balance adjusted and recorded.");
    setShowAdjustment(false);
    setAdjustment({ membership_id: "", leave_type: "annual", quantity: "", reason: "" });
    await load();
  };

  const currentPolicy = policies.find((item) => item.leave_type === selectedType);
  return <section className="workspace-card slb-card">
    <div className="workspace-card-heading slb-heading">
      <div><h2>{canManage ? "Staff leave balances" : "My leave balances"}</h2>
        <p>{canManage ? "Review available days and configure school leave rules." : "Your paid leave allowance, usage and pending requests."}</p></div>
      <div className="slb-actions">
        {canManage && <button className="workspace-secondary" onClick={() => { selectPolicy(selectedType); setShowPolicy(true); }}><SlidersHorizontal size={14}/> Leave policies</button>}
        {canManage && <button className="workspace-secondary" onClick={() => { setError(""); setShowAdjustment(true); }}><Plus size={14}/> Adjust balance</button>}
        <button className="workspace-secondary" onClick={() => void load()}><RefreshCw size={14}/> Refresh</button>
      </div>
    </div>
    {error && <div className="workspace-error"><strong>Leave balances need attention</strong><p>{error}</p></div>}
    {loading ? <WorkspaceContentSkeleton />
      : balances.length ? <div className="workspace-table-wrap"><table className="slb-table"><thead><tr>{canManage&&<th>STAFF MEMBER</th>}<th>LEAVE TYPE</th><th>ANNUAL ALLOWANCE</th><th>CREDITED</th><th>USED</th><th>PENDING</th><th>AVAILABLE</th></tr></thead><tbody>
        {balances.map((item, index) => <tr key={(item.membership_id ?? "self")+"-"+item.leave_type+"-"+index}>
          {canManage&&<td><strong>{item.staff_name}</strong><small className="staff-email">{item.employee_number || ""}</small></td>}
          <td>{label(item.leave_type)}<small className="staff-email">Year from {item.leave_year_start}</small></td>
          <td>{amount(item.annual_entitlement)} days</td><td>{amount(item.earned + item.adjustments)} days</td><td>{amount(item.used)} days</td><td>{amount(item.pending)} days</td><td><strong className={item.available < 0 ? "slb-negative" : ""}>{amount(item.available)} days</strong></td>
        </tr>)}
      </tbody></table></div> : <div className="staff-empty"><ShieldCheck size={20}/><strong>No leave balances configured</strong><span>{canManage ? "Choose Leave policies to configure the paid leave types and entitlements your school uses." : "Your school has not configured paid leave entitlements yet. Contact school management for details."}</span></div>}
    <div className="staff-policy-note"><ShieldCheck size={16}/><span>Pending requests are reserved separately. Only approved paid leave is deducted. Unpaid leave does not consume a paid leave balance. Leave days exclude weekends by default unless a policy says otherwise.</span></div>

    {showPolicy && <div className="workspace-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setShowPolicy(false); }}>
      <section className="workspace-modal staff-modal slb-modal" role="dialog" aria-modal="true" aria-labelledby="slb-policy-title">
        <div className="workspace-modal-heading"><div><span className="workspace-eyebrow">SCHOOL HR SETTINGS</span><h2 id="slb-policy-title">Leave policies</h2><p>Set allowances and rules for this school.</p></div><button type="button" onClick={() => setShowPolicy(false)} aria-label="Close">×</button></div>
        <form onSubmit={savePolicy}>
          <label>Leave type<Select value={selectedType} onChange={(event) => selectPolicy(event.target.value)}>{types.map(([key, name]) => <option key={key} value={key}>{name}</option>)}</Select></label>
          <div className="slb-toggle-row"><label><input type="checkbox" checked={policy.is_active} onChange={(event) => setPolicy({ ...policy, is_active: event.target.checked })}/> Policy active</label>{policy.leave_type !== "unpaid" && <label><input type="checkbox" checked={policy.is_paid} onChange={(event) => setPolicy({ ...policy, is_paid: event.target.checked, annual_entitlement: event.target.checked ? policy.annual_entitlement : 0 })}/> Paid leave</label>}</div>
          {policy.is_paid && <div className="workspace-form-row"><label>Annual entitlement (days)<input required min="0.01" max="366" step="0.5" type="number" value={policy.annual_entitlement || ""} onChange={(event) => setPolicy({ ...policy, annual_entitlement: Number(event.target.value) })}/></label><label>Accrual method<Select value={policy.accrual_method} onChange={(event) => setPolicy({ ...policy, accrual_method: event.target.value })}><option value="upfront">Granted upfront</option><option value="monthly">Accrued monthly</option></Select></label></div>}
          <label className="slb-check"><input type="checkbox" checked={policy.count_weekends} onChange={(event) => setPolicy({ ...policy, count_weekends: event.target.checked })}/> Count Saturdays and Sundays as leave days</label>
          {policy.is_paid && <><div className="workspace-form-row"><label>Carry-forward limit (days)<input min="0" max="366" step="0.5" type="number" value={policy.carry_forward_limit} onChange={(event) => setPolicy({ ...policy, carry_forward_limit: Number(event.target.value) })}/></label><label>Carry-forward expiry (months)<input min="0" max="24" type="number" value={policy.carry_forward_expiry_months} onChange={(event) => setPolicy({ ...policy, carry_forward_expiry_months: Number(event.target.value) })}/><small className="slb-field-hint">0 means carried days do not expire.</small></label></div><label className="slb-check"><input type="checkbox" checked={policy.allow_negative_balance} onChange={(event) => setPolicy({ ...policy, allow_negative_balance: event.target.checked })}/> Allow requests that exceed the available balance</label></>}
          <div className="slb-year-settings"><strong>Leave year starts on</strong><div className="workspace-form-row"><label>Month<Select value={policy.year_start_month} onChange={(event) => setPolicy({ ...policy, year_start_month: Number(event.target.value) })}>{Array.from({ length: 12 }, (_, i) => <option key={i+1} value={i+1}>{new Date(2020,i,1).toLocaleString(undefined,{month:"long"})}</option>)}</Select></label><label>Day<input min="1" max="31" type="number" value={policy.year_start_day} onChange={(event) => setPolicy({ ...policy, year_start_day: Number(event.target.value) })}/></label></div></div>
          {currentPolicy && <p className="slb-hint">Saving changes affects future calculations. Existing balance transactions and approved leave records are preserved.</p>}
          {error && <div className="workspace-form-error">{error}</div>}
          <div className="workspace-modal-actions"><button type="button" className="workspace-secondary" onClick={() => setShowPolicy(false)}>Cancel</button><button type="submit" className="workspace-primary" disabled={saving}>{saving ? <LoaderCircle className="staff-spin" size={14}/> : <Check size={14}/>} Save policy</button></div>
        </form>
      </section>
    </div>}

    {showAdjustment && <div className="workspace-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setShowAdjustment(false); }}>
      <section className="workspace-modal staff-modal slb-modal" role="dialog" aria-modal="true" aria-labelledby="slb-adjust-title">
        <div className="workspace-modal-heading"><div><span className="workspace-eyebrow">AUDITED BALANCE ENTRY</span><h2 id="slb-adjust-title">Adjust leave balance</h2><p>Use positive days to add or negative days to deduct.</p></div><button type="button" onClick={() => setShowAdjustment(false)} aria-label="Close">×</button></div>
        <form onSubmit={saveAdjustment}>
          <label>Staff member<Select required value={adjustment.membership_id} onChange={(event) => setAdjustment({ ...adjustment, membership_id: event.target.value })}><option value="">Choose staff member</option>{staff.map((member) => <option key={member.membership_id} value={member.membership_id}>{member.full_name}{member.employee_number ? " · "+member.employee_number : ""}</option>)}</Select></label>
          <label>Leave type<Select value={adjustment.leave_type} onChange={(event) => setAdjustment({ ...adjustment, leave_type: event.target.value })}>{types.filter(([key]) => key !== "unpaid").map(([key, name]) => <option key={key} value={key}>{name}</option>)}</Select></label>
          <label>Adjustment in days<input required type="number" step="0.5" min="-366" max="366" value={adjustment.quantity} onChange={(event) => setAdjustment({ ...adjustment, quantity: event.target.value })}/></label>
          <label>Reason<textarea required minLength={3} maxLength={500} rows={3} value={adjustment.reason} onChange={(event) => setAdjustment({ ...adjustment, reason: event.target.value })} placeholder="Explain why this balance is being adjusted"/></label>
          {error && <div className="workspace-form-error">{error}</div>}
          <div className="workspace-modal-actions"><button type="button" className="workspace-secondary" onClick={() => setShowAdjustment(false)}>Cancel</button><button type="submit" className="workspace-primary" disabled={saving}><Check size={14}/> Record adjustment</button></div>
        </form>
      </section>
    </div>}
  </section>;
}
