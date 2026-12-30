import { useCallback, useEffect, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import type { FormEvent } from "react";
import { Users, CalendarDays, Plus, Pencil, LoaderCircle, RefreshCw, Check, X, ClipboardList, ShieldCheck, Send, Ban } from "lucide-react";
import { supabase } from "./supabase";
import "./staff-management.css";
import StaffDocuments from "./StaffDocuments";
import StaffLeaveBalances from "./StaffLeaveBalances";
import { Select } from "./SearchableSelect";

type StaffMember = {
  membership_id: string; user_id: string; full_name: string; email: string;
  member_role: string; member_status: string; employee_number: string | null;
  job_title: string | null; department: string | null; employment_type: string | null;
  employment_status: string | null; start_date: string | null; end_date: string | null;
};
type LeaveRequest = {
  request_id: string; membership_id?: string; staff_name?: string; employee_number?: string | null;
  leave_type: string; start_date: string; end_date: string; reason: string;
  request_status: string; review_note: string | null; reviewed_at: string | null; created_at: string; is_own?: boolean;
};
type OwnLeaveBalance = { leave_type: string; available: number; pending: number; annual_entitlement: number; used: number };
type ProfileDraft = {
  job_title: string; department: string; employment_type: string;
  employment_status: string; start_date: string; end_date: string;
};
const emptyProfile: ProfileDraft = {
  job_title: "", department: "", employment_type: "full_time",
  employment_status: "active", start_date: "", end_date: "",
};
const leaveTypes = [
  { value: "annual", label: "Annual leave" }, { value: "sick", label: "Sick leave" },
  { value: "compassionate", label: "Compassionate leave" }, { value: "unpaid", label: "Unpaid leave" },
  { value: "maternity", label: "Maternity leave" }, { value: "paternity", label: "Paternity leave" },
  { value: "other", label: "Other" },
];
function pretty(value: string) { return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()); }
function dateLabel(value: string) { return new Date(value + "T00:00:00").toLocaleDateString(undefined,{day:"numeric",month:"short",year:"numeric"}); }

export default function StaffManagement({ schoolId, canManage, canRead, canRequestLeave, onNotify, initialTab = "directory" }: {
  schoolId: string; canManage: boolean; canRead: boolean; canRequestLeave: boolean; onNotify: (message: string) => void; initialTab?: "directory" | "leave";
}) {
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
  const [ownLeaveBalances, setOwnLeaveBalances] = useState<OwnLeaveBalance[]>([]);
  const [ownLeaveBalanceError, setOwnLeaveBalanceError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"directory" | "leave" | "balances">(initialTab);
  const [profileMember, setProfileMember] = useState<StaffMember | null>(null);
  const [documentMember, setDocumentMember] = useState<StaffMember | null>(null);
  const [profileDraft, setProfileDraft] = useState<ProfileDraft>(emptyProfile);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [leaveDraft, setLeaveDraft] = useState({ leave_type: "annual", start_date: "", end_date: "", reason: "" });
  const [reviewNotes, setReviewNotes] = useState<Record<string,string>>({});

  const load = useCallback(async () => {
    if (!supabase || !canRead) { setStaff([]); setLeaveRequests([]); setLoading(false); return; }
    setLoading(true);
    setError("");
    const [staffResult, leaveResult, balanceResult] = await Promise.all([
      supabase.rpc("get_school_staff_directory", { p_school_id: schoolId }),
      canManage
        ? supabase.rpc("get_school_staff_leave_requests", { p_school_id: schoolId })
        : canRequestLeave
          ? supabase.rpc("get_my_staff_leave_requests", { p_school_id: schoolId })
          : Promise.resolve({ data: [], error: null }),
      canRequestLeave
        ? supabase.rpc("get_my_staff_leave_balances", { p_school_id: schoolId })
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (staffResult.error || leaveResult.error) {
      setError(staffResult.error?.message || leaveResult.error?.message || "Staff records could not be loaded.");
      setStaff([]);
      setLeaveRequests([]);
    } else {
      setStaff((staffResult.data ?? []) as StaffMember[]);
      setLeaveRequests((leaveResult.data ?? []) as LeaveRequest[]);
    }
    if (balanceResult.error) {
      setOwnLeaveBalances([]);
      setOwnLeaveBalanceError("Your leave balance could not be checked. Refresh the page before submitting a leave request.");
    } else {
      setOwnLeaveBalances((balanceResult.data ?? []) as OwnLeaveBalance[]);
      setOwnLeaveBalanceError("");
    }
    setLoading(false);
  }, [schoolId, canManage, canRead, canRequestLeave]);

  useEffect(() => { void load(); }, [load]);

  const openProfile = (member: StaffMember) => {
    setProfileMember(member);
    setProfileDraft({
      job_title: member.job_title ?? "",
      department: member.department ?? "", employment_type: member.employment_type ?? "full_time",
      employment_status: member.employment_status ?? "active", start_date: member.start_date ?? "",
      end_date: member.end_date ?? "",
    });
    setError("");
  };

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || !canManage || !profileMember) return;
    setSaving(true);
    setError("");
    const { error: saveError } = await supabase.rpc("save_school_staff_profile", {
      p_school_id: schoolId, p_membership_id: profileMember.membership_id,
      p_job_title: profileDraft.job_title.trim() || null,
      p_department: profileDraft.department.trim() || null,
      p_employment_type: profileDraft.employment_type,
      p_employment_status: profileDraft.employment_status,
      p_start_date: profileDraft.start_date || null,
      p_end_date: profileDraft.end_date || null,
    });
    setSaving(false);
    if (saveError) { setError(saveError.message || "Staff profile could not be saved."); return; }
    setProfileMember(null);
    onNotify("Staff profile updated.");
    await load();
  };

  const submitLeave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || !canRequestLeave) return;
    setSaving(true);
    setError("");
    const { error: requestError } = await supabase.rpc("submit_staff_leave_request", {
      p_school_id: schoolId, p_leave_type: leaveDraft.leave_type,
      p_start_date: leaveDraft.start_date, p_end_date: leaveDraft.end_date, p_reason: leaveDraft.reason.trim(),
    });
    setSaving(false);
    if (requestError) { setError(requestError.message || "Leave request could not be submitted."); return; }
    setLeaveOpen(false);
    setLeaveDraft({ leave_type: "annual", start_date: "", end_date: "", reason: "" });
    onNotify("Leave request submitted for review.");
    setTab("leave");
    await load();
  };

  const reviewLeave = async (request: LeaveRequest, decision: "approved" | "rejected") => {
    if (!supabase || !canManage) return;
    setSaving(true);
    setError("");
    const { error: reviewError } = await supabase.rpc("review_staff_leave_request", {
      p_school_id: schoolId, p_request_id: request.request_id,
      p_decision: decision, p_review_note: reviewNotes[request.request_id]?.trim() || null,
    });
    setSaving(false);
    if (reviewError) { setError(reviewError.message || "Leave request could not be reviewed."); return; }
    onNotify(decision === "approved" ? "Leave request approved." : "Leave request declined.");
    await load();
  };

  const cancelLeave = async (request: LeaveRequest) => {
    if (!supabase || !canRequestLeave) return;
    setSaving(true);
    setError("");
    const { error: cancelError } = await supabase.rpc("cancel_my_staff_leave_request", {
      p_school_id: schoolId, p_request_id: request.request_id,
    });
    setSaving(false);
    if (cancelError) { setError(cancelError.message || "Leave request could not be cancelled."); return; }
    onNotify("Pending leave request cancelled.");
    await load();
  };

  if (!canRead) return <section className="workspace-card"><div className="staff-empty">Your school access does not include the staff directory.</div></section>;

  return <>
    <div className="staff-summary"><div><span><Users size={18}/></span><div><strong>Staff & HR</strong><p>{staff.length} school staff records · {leaveRequests.filter((item)=>item.request_status==="pending").length} pending leave requests</p></div></div><div className="staff-summary-actions">{canRequestLeave&&<button className="workspace-secondary" onClick={()=>{setError("");setLeaveOpen(true);}}><Plus size={14}/> Request leave</button>}<button className="workspace-secondary" onClick={()=>void load()}><RefreshCw size={14}/> Refresh</button></div></div>
    <div className="staff-tabs"><button className={tab==="directory"?"active":""} onClick={()=>setTab("directory")}><Users size={15}/> Staff directory</button><button className={tab==="leave"?"active":""} onClick={()=>setTab("leave")}><CalendarDays size={15}/> Leave {canManage?"management":"requests"}<small>{leaveRequests.length}</small></button>{(canManage||canRequestLeave)&&<button className={tab==="balances"?"active":""} onClick={()=>setTab("balances")}><ShieldCheck size={15}/> Balances</button>}</div>
    {error&&<div className="workspace-error"><strong>Staff records need attention</strong><p>{error}</p></div>}
    {loading?<WorkspaceContentSkeleton />:tab==="directory"?<section className="workspace-card"><div className="workspace-card-heading"><div><h2>Staff directory</h2><p>Employment details linked to active school memberships.</p></div></div>{staff.length?<div className="workspace-table-wrap"><table><thead><tr><th>STAFF MEMBER</th><th>ROLE</th><th>EMPLOYEE NO.</th><th>JOB TITLE / DEPARTMENT</th><th>EMPLOYMENT</th>{canManage&&<th>HR FILES</th>}{canManage&&<th></th>}</tr></thead><tbody>{staff.map((member)=><tr key={member.membership_id}><td><strong>{member.full_name}</strong><small className="staff-email">{member.email}</small></td><td>{pretty(member.member_role)}</td><td>{member.employee_number||"—"}</td><td>{member.job_title||"Not set"}<small className="staff-email">{member.department||""}</small></td><td><span className={"record-status status-"+(member.employment_status||"active")}>{pretty(member.employment_status||"Profile pending")}</span></td>{canManage&&<td><button className="workspace-secondary staff-edit-button" onClick={()=>setDocumentMember(member)}><ClipboardList size={13}/> Documents</button></td>}{canManage&&<td><button className="workspace-secondary staff-edit-button" onClick={()=>openProfile(member)}><Pencil size={13}/>{member.job_title?"Edit profile":"Complete profile"}</button></td>}</tr>)}</tbody></table></div>:<div className="staff-empty"><Users size={20}/><strong>No staff members found</strong><span>Invite teachers and staff through People & access. Their HR profiles will appear here.</span></div>}</section>:tab==="leave"?<section className="workspace-card"><div className="workspace-card-heading"><div><h2>{canManage?"Leave requests":"My leave requests"}</h2><p>{canManage?"Review staff leave and record decisions.":"Track the status of leave requests you submitted."}</p></div></div>{leaveRequests.length?<div className="staff-leave-list">{leaveRequests.map((request)=><article key={request.request_id}><div className="staff-leave-top"><div><strong>{request.staff_name||"Your request"}{request.employee_number?" · "+request.employee_number:""}</strong><small>{pretty(request.leave_type)} · {dateLabel(request.start_date)} – {dateLabel(request.end_date)}</small></div><span className={"record-status status-"+request.request_status}>{pretty(request.request_status)}</span></div><p>{request.reason}</p>{request.review_note&&<div className="staff-review-note"><ShieldCheck size={13}/>{request.review_note}</div>}{canManage&&request.request_status==="pending"&&!request.is_own&&<div className="staff-review-actions"><input aria-label="Review note" placeholder="Optional review note" value={reviewNotes[request.request_id]??""} onChange={(event)=>setReviewNotes({...reviewNotes,[request.request_id]:event.target.value})}/><button className="workspace-primary compact" disabled={saving} onClick={()=>void reviewLeave(request,"approved")}><Check size={13}/> Approve</button><button className="workspace-secondary" disabled={saving} onClick={()=>void reviewLeave(request,"rejected")}><X size={13}/> Decline</button></div>}{(request.is_own||!canManage)&&canRequestLeave&&request.request_status==="pending"&&<button className="workspace-secondary staff-cancel-button" disabled={saving} onClick={()=>void cancelLeave(request)}><Ban size={13}/> Cancel request</button>}</article>)}</div>:<div className="staff-empty"><ClipboardList size={20}/><strong>No leave requests</strong><span>{canManage?"Staff leave requests will appear here for review.":"Your submitted leave requests will appear here."}</span></div>}</section>:<StaffLeaveBalances schoolId={schoolId} staff={staff.map((member)=>({membership_id:member.membership_id,full_name:member.full_name,employee_number:member.employee_number}))} canManage={canManage} onNotify={onNotify}/>}
    <div className="staff-policy-note"><ShieldCheck size={16}/><span>Staff records and leave decisions are school-scoped and audited. Payroll, salary calculations and statutory deductions are not enabled in this module.</span></div>

    {documentMember&&<StaffDocuments schoolId={schoolId} membershipId={documentMember.membership_id} staffName={documentMember.full_name} onClose={()=>setDocumentMember(null)} onNotify={onNotify}/>}
    {profileMember&&<div className="workspace-modal-backdrop" role="presentation" onMouseDown={(event)=>{if(event.target===event.currentTarget&&!saving)setProfileMember(null);}}><section className="workspace-modal staff-modal" role="dialog" aria-modal="true" aria-labelledby="staff-profile-title"><div className="workspace-modal-heading"><div><span className="workspace-eyebrow">STAFF MANAGEMENT</span><h2 id="staff-profile-title">{profileMember.full_name}</h2><p>{profileMember.email} · {pretty(profileMember.member_role)}</p></div><button onClick={()=>setProfileMember(null)} aria-label="Close"><X size={18}/></button></div><form onSubmit={saveProfile}><div className="workspace-form-row"><label>Employee number<input value={profileMember.employee_number || "Generated automatically when saved"} readOnly aria-readonly="true"/></label><label>Job title<input maxLength={100} value={profileDraft.job_title} onChange={(event)=>setProfileDraft({...profileDraft,job_title:event.target.value})}/></label></div><div className="workspace-form-row"><label>Department<input maxLength={100} value={profileDraft.department} onChange={(event)=>setProfileDraft({...profileDraft,department:event.target.value})}/></label><label>Employment type<Select value={profileDraft.employment_type} onChange={(event)=>setProfileDraft({...profileDraft,employment_type:event.target.value})}><option value="full_time">Full-time</option><option value="part_time">Part-time</option><option value="contract">Contract</option><option value="volunteer">Volunteer</option></Select></label></div><div className="workspace-form-row"><label>Employment status<Select value={profileDraft.employment_status} onChange={(event)=>setProfileDraft({...profileDraft,employment_status:event.target.value})}><option value="active">Active</option><option value="on_leave">On leave</option><option value="ended">Ended</option></Select></label><label>Start date<input type="date" value={profileDraft.start_date} onChange={(event)=>setProfileDraft({...profileDraft,start_date:event.target.value})}/></label></div><label>End date<input type="date" value={profileDraft.end_date} onChange={(event)=>setProfileDraft({...profileDraft,end_date:event.target.value})}/></label>{error&&<div className="workspace-form-error">{error}</div>}<div className="workspace-modal-actions"><button type="button" className="workspace-secondary" onClick={()=>setProfileMember(null)}>Cancel</button><button type="submit" className="workspace-primary" disabled={saving}>{saving?<LoaderCircle className="staff-spin" size={14}/>:<Check size={14}/>} Save profile</button></div></form></section></div>}
    {leaveOpen&&<div className="workspace-modal-backdrop" role="presentation" onMouseDown={(event)=>{if(event.target===event.currentTarget&&!saving)setLeaveOpen(false);}}><section className="workspace-modal staff-modal" role="dialog" aria-modal="true" aria-labelledby="leave-request-title"><div className="workspace-modal-heading"><div><span className="workspace-eyebrow">STAFF SELF-SERVICE</span><h2 id="leave-request-title">Request leave</h2><p>Your request will be sent to school management for review.</p></div><button onClick={()=>setLeaveOpen(false)} aria-label="Close"><X size={18}/></button></div><form onSubmit={submitLeave}><label>Leave type<Select value={leaveDraft.leave_type} onChange={(event)=>setLeaveDraft({...leaveDraft,leave_type:event.target.value})}>{leaveTypes.map((item)=><option key={item.value} value={item.value}>{item.label}</option>)}</Select></label>{(()=>{const balance=ownLeaveBalances.find(item=>item.leave_type===leaveDraft.leave_type);return <div className="staff-policy-note" role="status">{ownLeaveBalanceError|| (balance ? `Available ${Number(balance.available).toLocaleString(undefined,{maximumFractionDigits:2})} days · ${Number(balance.pending).toLocaleString(undefined,{maximumFractionDigits:2})} days pending` : "No balance is configured for this leave type. School policy and approval rules still apply.")}</div>;})()}<div className="workspace-form-row"><label>Start date<input required type="date" value={leaveDraft.start_date} onChange={(event)=>setLeaveDraft({...leaveDraft,start_date:event.target.value})}/></label><label>End date<input required type="date" min={leaveDraft.start_date||undefined} value={leaveDraft.end_date} onChange={(event)=>setLeaveDraft({...leaveDraft,end_date:event.target.value})}/></label></div><label>Reason<textarea required minLength={5} maxLength={1000} rows={4} value={leaveDraft.reason} onChange={(event)=>setLeaveDraft({...leaveDraft,reason:event.target.value})} placeholder="Briefly explain the reason for your request"/></label>{error&&<div className="workspace-form-error">{error}</div>}<div className="workspace-modal-actions"><button type="button" className="workspace-secondary" onClick={()=>setLeaveOpen(false)}>Cancel</button><button type="submit" className="workspace-primary" disabled={saving}><Send size={14}/> Submit request</button></div></form></section></div>}
  </>;
}
