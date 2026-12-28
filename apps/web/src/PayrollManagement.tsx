import { useCallback, useEffect, useMemo, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import type { FormEvent } from "react";
import { Check, Plus, RefreshCw, ShieldCheck, Wallet, X } from "lucide-react";
import { supabase } from "./supabase";
import "./payroll-management.css";
import { Select } from "./SearchableSelect";
import PayrollLiabilitySettlements from "./PayrollLiabilitySettlements";

type Staff = { membership_id:string; full_name:string; employee_number:string|null; job_title:string|null; employment_status:string; monthly_basic_salary:number|null; compensation_effective_from:string|null };
type PayItem = { id:string; item_name:string; item_type:string; amount:number; effective_from:string; effective_to:string|null; is_active:boolean };
type CompensationHistory = { id:string; monthly_basic_salary:number; effective_from:string; effective_to:string|null; is_active:boolean; created_at:string };
type Run = { id:string; period_start:string; period_end:string; status:string; employee_count:number; total_gross:number; total_employee_deductions:number; total_net:number; total_employer_contributions:number; created_at:string; accrual_journal_entry_id:string|null; payment_journal_entry_id:string|null; payment_account_id:string|null; payment_entry_date:string|null; payment_confirmed:boolean; reversed_at:string|null; reversed_by:string|null; reversal_reason:string|null; reversal_entry_date:string|null; reversal_cash_effect_confirmed:boolean; accrual_reversal_journal_entry_id:string|null; payment_reversal_journal_entry_id:string|null };
type PaymentAccount = { id:string; account_code:string; account_name:string; system_key:string };
type Line = { membership_id:string; staff_name:string; employee_number:string|null; job_title:string|null; basic_salary:number; allowances:number; employee_deductions:number; employer_contributions:number; gross_pay:number; net_pay:number };
const money=(v:number)=>new Intl.NumberFormat("en-MW",{style:"currency",currency:"MWK",maximumFractionDigits:2}).format(Number(v||0));
const today=()=>new Date().toLocaleDateString("en-CA",{timeZone:"Africa/Blantyre"});
const firstOfMonth=()=>today().slice(0,7)+"-01";
const pretty=(v:string)=>v.replaceAll("_"," ").replace(/\b\w/g,x=>x.toUpperCase());

export default function PayrollManagement({schoolId,canManage,canApprove,onNotify}:{schoolId:string;canManage:boolean;canApprove:boolean;onNotify:(message:string)=>void}) {
  const [staff,setStaff]=useState<Staff[]>([]);
  const [items,setItems]=useState<PayItem[]>([]);
  const [history,setHistory]=useState<CompensationHistory[]>([]);
  const [runs,setRuns]=useState<Run[]>([]);
  const [selectedStaff,setSelectedStaff]=useState("");
  const [selectedRun,setSelectedRun]=useState<Run|null>(null);
  const [lines,setLines]=useState<Line[]>([]);
  const [period,setPeriod]=useState(firstOfMonth());
  const [salary,setSalary]=useState({amount:"",from:today(),to:""});
  const [item,setItem]=useState({name:"",type:"allowance",amount:"",from:today(),to:""});
  const [reference,setReference]=useState("");
  const [paymentAccounts,setPaymentAccounts]=useState<PaymentAccount[]>([]);
  const [paymentAccountId,setPaymentAccountId]=useState("");
  const [paymentDate,setPaymentDate]=useState(today());
  const [paymentConfirmed,setPaymentConfirmed]=useState(false);
  const [reversalDate,setReversalDate]=useState(today());
  const [reversalReason,setReversalReason]=useState("");
  const [reversalCashEffectConfirmed,setReversalCashEffectConfirmed]=useState(false);
  const [tab,setTab]=useState<"compensation"|"runs">("compensation");
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState("");

  const load=useCallback(async()=>{
    if(!supabase){setLoading(false);setError("Payroll service is unavailable.");return;}
    setLoading(true);setError("");
    const [s,r]=await Promise.all([
      supabase.rpc("get_school_payroll_staff",{p_school_id:schoolId}),
      supabase.rpc("get_school_payroll_runs",{p_school_id:schoolId})
    ]);
    if(s.error||r.error){setError(s.error?.message||r.error?.message||"Payroll records could not be loaded.");setStaff([]);setRuns([]);}
    else {const rows=(s.data??[]) as Staff[];setStaff(rows);setRuns((r.data??[]) as Run[]);if(!selectedStaff&&rows.length)setSelectedStaff(rows[0].membership_id);else if(selectedStaff&&!rows.some(x=>x.membership_id===selectedStaff))setSelectedStaff(rows[0]?.membership_id??"");}
    setLoading(false);
  },[schoolId,selectedStaff]);

  const loadHistory=useCallback(async()=>{
    if(!supabase||!selectedStaff){setHistory([]);return;}
    const {data,error:e}=await supabase.rpc("get_school_staff_compensation_history",{p_school_id:schoolId,p_membership_id:selectedStaff});
    if(e){setError(e.message);setHistory([]);}else setHistory((data??[]) as CompensationHistory[]);
  },[schoolId,selectedStaff]);
  const loadItems=useCallback(async()=>{
    if(!supabase||!selectedStaff){setItems([]);return;}
    const {data,error:e}=await supabase.rpc("get_school_staff_pay_items",{p_school_id:schoolId,p_membership_id:selectedStaff});
    if(e){setError(e.message);setItems([]);}else setItems((data??[]) as PayItem[]);
  },[schoolId,selectedStaff]);
  useEffect(()=>{void load();},[load]);
  useEffect(()=>{void loadItems();},[loadItems]);
  useEffect(()=>{void loadHistory();},[loadHistory]);
  const selected=useMemo(()=>staff.find(x=>x.membership_id===selectedStaff)??null,[staff,selectedStaff]);

  const saveSalary=async(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();if(!supabase||!selectedStaff||!canManage)return;
    setSaving(true);setError("");
    const {error:e2}=await supabase.rpc("save_school_staff_compensation",{p_school_id:schoolId,p_membership_id:selectedStaff,p_monthly_basic_salary:Number(salary.amount),p_effective_from:salary.from,p_effective_to:salary.to||null});
    setSaving(false);if(e2){setError(e2.message);return;}
    setSalary({amount:"",from:today(),to:""});onNotify("Compensation record saved.");await load();
  };
  const deactivateItem=async(payItem:PayItem)=>{
    if(!supabase||!selectedStaff||!canManage||!window.confirm("Deactivate this recurring payroll item? Existing payroll snapshots will remain unchanged."))return;
    setSaving(true);setError("");
    const {error:e}=await supabase.rpc("save_school_staff_pay_item",{p_school_id:schoolId,p_membership_id:selectedStaff,p_item_id:payItem.id,p_item_name:payItem.item_name,p_item_type:payItem.item_type,p_amount:Number(payItem.amount),p_effective_from:payItem.effective_from,p_effective_to:payItem.effective_to,p_is_active:false});
    setSaving(false);if(e){setError(e.message);return;}onNotify("Recurring payroll item deactivated.");await loadItems();
  };
  const saveItem=async(e:FormEvent<HTMLFormElement>)=>{
    e.preventDefault();if(!supabase||!selectedStaff||!canManage)return;
    setSaving(true);setError("");
    const {error:e2}=await supabase.rpc("save_school_staff_pay_item",{p_school_id:schoolId,p_membership_id:selectedStaff,p_item_id:null,p_item_name:item.name.trim(),p_item_type:item.type,p_amount:Number(item.amount),p_effective_from:item.from,p_effective_to:item.to||null,p_is_active:true});
    setSaving(false);if(e2){setError(e2.message);return;}
    setItem({name:"",type:"allowance",amount:"",from:today(),to:""});onNotify("Recurring pay item saved.");await loadItems();
  };
  const createRun=async()=>{
    if(!supabase||!canManage)return;
    if(!/^\d{4}-\d{2}-01$/.test(period)){setError("Choose a calendar month.");return;}
    setSaving(true);setError("");
    const {error:e}=await supabase.rpc("create_school_payroll_run",{p_school_id:schoolId,p_period_start:period});
    setSaving(false);if(e){setError(e.message);return;}
    onNotify("Draft payroll created. Review the payslips before approval.");setTab("runs");await load();
  };
  const openRun=async(run:Run)=>{
    if(!supabase)return;
    setSaving(true);setError("");setPaymentAccounts([]);setPaymentAccountId("");setPaymentDate(today()>run.period_end?today():run.period_end);setPaymentConfirmed(false);setReversalDate(today()>(run.payment_entry_date||run.period_end)?today():(run.payment_entry_date||run.period_end));setReversalReason("");setReversalCashEffectConfirmed(false);
    const {data,error:e}=await supabase.rpc("get_school_payroll_run_lines",{p_school_id:schoolId,p_run_id:run.id});
    if(e){setSaving(false);setError(e.message);return;}
    if(run.status==="approved"&&canManage){
      const accounts=await supabase.rpc("get_school_payroll_payment_accounts",{p_school_id:schoolId});
      if(accounts.error){setError("Payment account options are unavailable: "+accounts.error.message);setPaymentAccounts([]);}
      else {
        const choices=(accounts.data??[]) as PaymentAccount[];
        setPaymentAccounts(choices);setPaymentAccountId(choices[0]?.id??"");
      }
    }
    setSaving(false);setSelectedRun(run);setLines((data??[]) as Line[]);
  };
  const approve=async()=>{
    if(!supabase||!selectedRun||!canApprove)return;setSaving(true);setError("");
    const {error:e}=await supabase.rpc("approve_school_payroll_run",{p_school_id:schoolId,p_run_id:selectedRun.id});
    setSaving(false);if(e){setError(e.message);return;}onNotify("Payroll approved and the accrual journal was posted.");setSelectedRun(null);await load();
  };
  const markPaid=async()=>{
    if(!supabase||!selectedRun||!canManage||!paymentAccountId||!paymentDate||!reference.trim()||!paymentConfirmed)return;
    setSaving(true);setError("");
    const {error:e}=await supabase.rpc("mark_school_payroll_run_paid",{
      p_school_id:schoolId,p_run_id:selectedRun.id,p_payment_reference:reference.trim(),
      p_payment_account_id:paymentAccountId,p_payment_date:paymentDate,p_payment_confirmed:paymentConfirmed,
    });
    setSaving(false);if(e){setError(e.message);return;}
    onNotify("Payroll settlement posted to the ledger. EduManager did not initiate the transfer.");
    setSelectedRun(null);setReference("");setPaymentConfirmed(false);await load();
  };
  const reversePayroll=async()=>{
    if(!supabase||!selectedRun||!canApprove||!reversalDate||reversalReason.trim().length<3)return;
    if(selectedRun.status==="paid"&&!reversalCashEffectConfirmed)return;
    setSaving(true);setError("");
    const {error:e}=await supabase.rpc("reverse_school_payroll_run",{
      p_school_id:schoolId,p_run_id:selectedRun.id,p_reversal_date:reversalDate,
      p_reason:reversalReason.trim(),p_cash_effect_confirmed:selectedRun.status==="paid"?reversalCashEffectConfirmed:false,
    });
    setSaving(false);if(e){setError(e.message);return;}
    onNotify("Payroll reversed with linked opposite journals. EduManager did not move or refund money.");
    setSelectedRun(null);setReversalReason("");setReversalCashEffectConfirmed(false);await load();
  };
  const voidDraft=async()=>{
    if(!supabase||!selectedRun||!canManage)return;const reason=window.prompt("Reason for voiding this draft payroll?");if(!reason)return;
    setSaving(true);setError("");const {error:e}=await supabase.rpc("void_school_payroll_run",{p_school_id:schoolId,p_run_id:selectedRun.id,p_reason:reason});
    setSaving(false);if(e){setError(e.message);return;}onNotify("Draft payroll voided.");setSelectedRun(null);await load();
  };

  return <div className="payroll-page">
    <div className="payroll-intro"><div><span className="workspace-eyebrow">CONFIDENTIAL · SCHOOL HR</span><h2>Payroll & payslips</h2><p>Manage monthly compensation, prepare payroll and review payslips. Payroll approval posts the accrual; recording payment posts the actual settlement. Currency: MWK.</p></div><button className="workspace-secondary" onClick={()=>void load()}><RefreshCw size={14}/> Refresh</button></div>
    <div className="payroll-tabs"><button className={tab==="compensation"?"active":""} onClick={()=>setTab("compensation")}>Compensation & items</button><button className={tab==="runs"?"active":""} onClick={()=>setTab("runs")}>Payroll runs <small>{runs.length}</small></button></div>
    {error&&<div className="workspace-error"><strong>Payroll needs attention</strong><p>{error}</p></div>}
    {loading?<WorkspaceContentSkeleton />:tab==="compensation"?<>
      <section className="workspace-card payroll-card"><div className="workspace-card-heading"><div><h2>Staff compensation</h2><p>Salary rates are effective-dated; previous rates remain in the history.</p></div></div>
        {staff.length?<><label className="payroll-staff-select">Staff member<Select value={selectedStaff} onChange={e=>setSelectedStaff(e.target.value)}>{staff.map(s=><option key={s.membership_id} value={s.membership_id}>{s.full_name}{s.employee_number?" · "+s.employee_number:""}</option>)}</Select></label>
        {selected&&<div className="payroll-current"><span>Current monthly basic salary</span><strong>{selected.monthly_basic_salary===null?"Not configured":money(selected.monthly_basic_salary)}</strong><small>{selected.compensation_effective_from?"Effective "+selected.compensation_effective_from:"No active compensation record"}</small></div>}
        {history.length>0&&<div className="workspace-table-wrap payroll-history"><table><thead><tr><th>SALARY RATE</th><th>EFFECTIVE FROM</th><th>EFFECTIVE TO</th><th>STATUS</th></tr></thead><tbody>{history.map(h=><tr key={h.id}><td>{money(h.monthly_basic_salary)}</td><td>{h.effective_from}</td><td>{h.effective_to||"Open-ended"}</td><td>{h.is_active?"Active":"Inactive"}</td></tr>)}</tbody></table></div>}</>:<div className="staff-empty"><Wallet size={20}/><strong>No active staff profiles</strong><span>Add staff in Staff Management before configuring compensation.</span></div>}
        {canManage&&selected&&<form className="payroll-form" onSubmit={saveSalary}><h3>Add salary rate</h3><div className="payroll-form-grid"><label>Monthly basic salary (MWK)<input required type="number" min="1" step="0.01" value={salary.amount} onChange={e=>setSalary({...salary,amount:e.target.value})}/></label><label>Effective from<input required type="date" value={salary.from} onChange={e=>setSalary({...salary,from:e.target.value})}/></label><label>Effective to (optional)<input type="date" value={salary.to} onChange={e=>setSalary({...salary,to:e.target.value})}/></label></div><button className="workspace-primary" disabled={saving}><Check size={14}/> Save compensation</button></form>}
      </section>
      {selected&&<section className="workspace-card payroll-card"><div className="workspace-card-heading"><div><h2>Recurring pay items</h2><p>Allowances, school-defined employee deductions and employer contributions. EduManager does not automatically deduct taxes.</p></div></div>
        {items.length?<div className="workspace-table-wrap"><table><thead><tr><th>ITEM</th><th>TYPE</th><th>MONTHLY AMOUNT</th><th>START DATE</th><th>STATUS</th>{canManage&&<th></th>}</tr></thead><tbody>{items.map(x=><tr key={x.id}><td>{x.item_name}</td><td>{pretty(x.item_type)}</td><td>{money(x.amount)}</td><td>{x.effective_from}</td><td>{x.is_active?"Active":"Inactive"}</td>{canManage&&<td>{x.is_active&&<button className="workspace-secondary compact" disabled={saving} onClick={()=>void deactivateItem(x)}>Deactivate</button>}</td>}</tr>)}</tbody></table></div>:<div className="staff-empty">No recurring pay items configured.</div>}
        {canManage&&<form className="payroll-form" onSubmit={saveItem}><h3>Add recurring pay item</h3><div className="payroll-form-grid"><label>Item name<input required minLength={2} maxLength={100} value={item.name} onChange={e=>setItem({...item,name:e.target.value})}/></label><label>Type<Select value={item.type} onChange={e=>setItem({...item,type:e.target.value})}><option value="allowance">Allowance</option><option value="employee_deduction">Employee deduction</option><option value="employer_contribution">Employer contribution</option></Select></label><label>Monthly amount (MWK)<input required type="number" min="0.01" step="0.01" value={item.amount} onChange={e=>setItem({...item,amount:e.target.value})}/></label><label>Effective from<input required type="date" value={item.from} onChange={e=>setItem({...item,from:e.target.value})}/></label><label>Effective to (optional)<input type="date" value={item.to} onChange={e=>setItem({...item,to:e.target.value})}/></label></div><button className="workspace-primary" disabled={saving}><Plus size={14}/> Add pay item</button></form>}
      </section>}
    </>:<section className="workspace-card payroll-card"><div className="workspace-card-heading"><div><h2>Monthly payroll runs</h2><p>Create a draft, review each payslip, approve it to post the salary accrual, then record the full net payment after it has actually been made. An open accounting period must cover the entire payroll month.</p></div></div>
      {canManage&&<div className="payroll-create"><label>Payroll month<input type="month" value={period.slice(0,7)} onChange={e=>setPeriod(e.target.value+"-01")}/></label><button className="workspace-primary" disabled={saving||!staff.length} onClick={()=>void createRun()}><Plus size={14}/> Create draft payroll</button></div>}
      {runs.length?<div className="workspace-table-wrap"><table><thead><tr><th>PERIOD</th><th>STAFF</th><th>GROSS</th><th>NET PAY</th><th>STATUS</th><th>LEDGER</th><th></th></tr></thead><tbody>{runs.map(r=><tr key={r.id}><td>{r.period_start.slice(0,7)}</td><td>{r.employee_count}</td><td>{money(r.total_gross)}</td><td><strong>{money(r.total_net)}</strong></td><td><span className={"record-status status-"+r.status}>{pretty(r.status)}</span></td><td><small>{r.accrual_journal_entry_id?"Accrual posted":r.status==="draft"?"Awaiting approval":r.status==="void"?"No posting · void":"Needs review"}</small>{r.payment_journal_entry_id&&<small> · Payment posted</small>}</td><td><button className="workspace-secondary compact" onClick={()=>void openRun(r)}>View payslips</button></td></tr>)}</tbody></table></div>:<div className="staff-empty"><Wallet size={20}/><strong>No payroll runs yet</strong><span>Configure compensation for all active staff, then create the first monthly draft.</span></div>}
    <PayrollLiabilitySettlements schoolId={schoolId} canManage={canManage}/>
    </section>}
    <div className="payroll-note"><ShieldCheck size={16}/><span>EduManager does not calculate or withhold income tax. Any deductions must be entered and managed by the school as recurring employee deductions. Approval is separate from preparation. Recording payment does not initiate a bank or mobile-money transfer.</span></div>
    {selectedRun&&<div className="workspace-modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget&&!saving){setSelectedRun(null);setPaymentConfirmed(false);setReference("");}}}><section className="workspace-modal payroll-modal" role="dialog" aria-modal="true" aria-labelledby="payroll-title">
      <div className="workspace-modal-heading"><div><span className="workspace-eyebrow">CONFIDENTIAL PAYSLIPS</span><h2 id="payroll-title">{selectedRun.period_start.slice(0,7)} payroll</h2><p>{selectedRun.employee_count} employees · {pretty(selectedRun.status)}</p></div><button onClick={()=>{setSelectedRun(null);setPaymentConfirmed(false);setReference("");}} aria-label="Close"><X size={18}/></button></div>
      <div className="payroll-totals"><div><small>Gross pay</small><strong>{money(selectedRun.total_gross)}</strong></div><div><small>Net pay</small><strong>{money(selectedRun.total_net)}</strong></div><div><small>Employer contributions</small><strong>{money(selectedRun.total_employer_contributions)}</strong></div></div>
      <div className="payroll-accounting-status"><span>Accrual journal: <strong>{selectedRun.accrual_journal_entry_id?"Posted":"Not posted"}</strong></span><span>Payment journal: <strong>{selectedRun.payment_journal_entry_id?"Posted":"Not yet posted"}</strong></span>{selectedRun.payment_entry_date&&<span>Payment date: <strong>{selectedRun.payment_entry_date}</strong></span>}{selectedRun.reversal_entry_date&&<span>Reversal date: <strong>{selectedRun.reversal_entry_date}</strong></span>}</div>
      <div className="workspace-table-wrap"><table><thead><tr><th>EMPLOYEE</th><th>BASIC</th><th>ALLOWANCES</th><th>DEDUCTIONS</th><th>NET PAY</th></tr></thead><tbody>{lines.map(l=><tr key={l.membership_id}><td>{l.staff_name}</td><td>{money(l.basic_salary)}</td><td>{money(l.allowances)}</td><td>{money(l.employee_deductions)}</td><td><strong>{money(l.net_pay)}</strong></td></tr>)}</tbody></table></div>
      {lines.map(l=><article className="payroll-payslip" key={"slip-"+l.membership_id}><h3>{l.staff_name}</h3><small>{l.employee_number||"Staff member"} · {l.job_title||"Position not set"}</small><div className="payroll-slip-grid"><span>Basic salary</span><strong>{money(l.basic_salary)}</strong><span>Allowances</span><strong>{money(l.allowances)}</strong><span>Employee deductions</span><strong>− {money(l.employee_deductions)}</strong><span>Employer contributions</span><strong>{money(l.employer_contributions)}</strong><span>Net pay</span><strong>{money(l.net_pay)}</strong></div></article>)}
      <div className="payroll-actions"><button className="workspace-secondary" onClick={()=>window.print()}>Print payslips</button>{selectedRun.status==="draft"&&canManage&&<button className="workspace-secondary" disabled={saving} onClick={()=>void voidDraft()}>Void draft</button>}{selectedRun.status==="draft"&&canApprove&&<button className="workspace-primary" disabled={saving} onClick={()=>void approve()}><Check size={14}/> Approve & post accrual</button>}</div>
      {selectedRun.status==="reversed"&&<div className="payroll-settlement-form">
        <h3>Payroll reversal recorded</h3>
        <p>Reversal date: {selectedRun.reversal_entry_date}. {selectedRun.reversal_reason}</p>
        {selectedRun.reversal_cash_effect_confirmed&&<p>Cash-effect acknowledgement recorded. The original payment and its opposite journal remain in the audit history.</p>}
      </div>}
      {(selectedRun.status==="approved"||selectedRun.status==="paid")&&canApprove&&<div className="payroll-settlement-form">
        <h3>Reverse payroll run</h3>
        <p>{selectedRun.status==="paid" ? "This reverses both the original salary payment and payroll accrual. Only proceed if the payment was not actually made or the full funds were returned to the school. EduManager does not initiate a refund." : "This reverses the approved payroll accrual. No cash or bank balance is changed because the run has not been marked paid."}</p>
        <div className="payroll-form-grid">
          <label>Reversal date<input type="date" required min={selectedRun.payment_entry_date||selectedRun.period_end} value={reversalDate} onChange={e=>setReversalDate(e.target.value)}/></label>
          <label>Reason<input required minLength={3} maxLength={400} value={reversalReason} onChange={e=>setReversalReason(e.target.value)} placeholder="Explain why this payroll run is being reversed"/></label>
        </div>
        {selectedRun.status==="paid"&&<label className="payroll-payment-confirm"><input type="checkbox" checked={reversalCashEffectConfirmed} onChange={e=>setReversalCashEffectConfirmed(e.target.checked)}/> I confirm the salary payment was not actually made, or the full funds were returned to the school, so reversing the cash/bank ledger is correct.</label>}
        <button className="workspace-primary" disabled={saving||!reversalDate||reversalReason.trim().length<3||(selectedRun.status==="paid"&&!reversalCashEffectConfirmed)} onClick={()=>void reversePayroll()}>Post payroll reversal</button>
      </div>}
      {selectedRun.status==="approved"&&canManage&&<div className="payroll-settlement-form">
        <h3>Record full net salary payment</h3>
        <p>First complete the transfer outside EduManager. This action records the settlement in the ledger; it does not send money.</p>
        <div className="payroll-form-grid">
          <label>Payment date<input type="date" required min={selectedRun.period_end} value={paymentDate} onChange={e=>setPaymentDate(e.target.value)}/></label>
          <label>Paid from<select value={paymentAccountId} onChange={e=>setPaymentAccountId(e.target.value)} required><option value="">Select cash, bank or mobile money</option>{paymentAccounts.map(a=><option key={a.id} value={a.id}>{a.account_code} · {a.account_name}</option>)}</select></label>
          <label>Payment reference<input required maxLength={120} value={reference} onChange={e=>setReference(e.target.value)} placeholder="Bank/mobile-money transaction reference"/></label>
        </div>
        {paymentAccounts.length===0&&<p className="workspace-error">No eligible cash, bank or mobile-money ledger account is available. Check the school's chart of accounts and your finance permissions.</p>}
        <label className="payroll-payment-confirm"><input type="checkbox" checked={paymentConfirmed} onChange={e=>setPaymentConfirmed(e.target.checked)}/> I confirm the full net payroll amount has already been transferred to employees using the selected account.</label>
        <button className="workspace-primary" disabled={saving||!paymentAccounts.length||!paymentAccountId||!paymentDate||reference.trim().length<3||!paymentConfirmed} onClick={()=>void markPaid()}>Post payroll payment</button>
      </div>
    </section></div>}
  </div>;
}
