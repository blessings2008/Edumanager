import { useCallback, useEffect, useState } from "react";
import { Check, RefreshCw, Wallet } from "lucide-react";
import { supabase } from "./supabase";

type Account = { id:string; accountCode:string; accountName:string; systemKey:string };
type Payment = { id:string; liabilityType:string; amount:number; paymentDate:string; paymentReference:string; journalEntryId:string|null };
type Workspace = { employeeDeductionsOutstanding:number; employerContributionsOutstanding:number; paymentAccounts:Account[]; payments:Payment[] };
const money=(v:number)=>new Intl.NumberFormat("en-MW",{style:"currency",currency:"MWK",maximumFractionDigits:2}).format(Number(v||0));
const today=()=>new Date().toLocaleDateString("en-CA",{timeZone:"Africa/Blantyre"});

export default function PayrollLiabilitySettlements({schoolId,canManage}:{schoolId:string;canManage:boolean}) {
  const [workspace,setWorkspace]=useState<Workspace|null>(null);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState("");
  const [notice,setNotice]=useState("");
  const [liabilityType,setLiabilityType]=useState<"employee_deductions"|"employer_contributions">("employee_deductions");
  const [amount,setAmount]=useState("");
  const [paymentAccountId,setPaymentAccountId]=useState("");
  const [paymentDate,setPaymentDate]=useState(today());
  const [reference,setReference]=useState("");
  const [confirmed,setConfirmed]=useState(false);

  const load=useCallback(async()=>{
    if(!supabase){setLoading(false);setError("Payroll service is unavailable.");return;}
    setLoading(true);setError("");
    const {data,error:e}=await supabase.rpc("get_school_payroll_liability_workspace",{p_school_id:schoolId});
    if(e){setError(e.message);setWorkspace(null);}
    else {
      const next=data as Workspace;
      setWorkspace(next);
      if(!paymentAccountId&&next.paymentAccounts?.length)setPaymentAccountId(next.paymentAccounts[0].id);
    }
    setLoading(false);
  },[schoolId,paymentAccountId]);
  useEffect(()=>{void load();},[load]);

  const outstanding=liabilityType==="employee_deductions"
    ?Number(workspace?.employeeDeductionsOutstanding||0):Number(workspace?.employerContributionsOutstanding||0);

  const submit=async()=>{
    if(!supabase||!canManage||saving||!workspace||!confirmed||!paymentAccountId||!paymentDate||reference.trim().length<3)return;
    const value=Number(amount);
    if(!Number.isFinite(value)||value<=0||value>outstanding){setError("Enter an amount greater than zero and no more than the outstanding balance.");return;}
    setSaving(true);setError("");setNotice("");
    const {error:e}=await supabase.rpc("record_school_payroll_liability_payment",{
      p_school_id:schoolId,p_liability_type:liabilityType,p_amount:value,
      p_payment_account_id:paymentAccountId,p_payment_date:paymentDate,
      p_payment_reference:reference.trim(),p_payment_confirmed:confirmed,
    });
    setSaving(false);
    if(e){setError(e.message);return;}
    setNotice("Liability settlement posted. EduManager did not initiate the transfer.");
    setAmount("");setReference("");setConfirmed(false);
    await load();
  };

  return <section className="workspace-card payroll-card payroll-liability-card">
    <div className="workspace-card-heading"><div><h2>Payroll liabilities & remittances</h2><p>Settle school-defined employee deductions and employer contributions after the actual payment has been made.</p></div><button className="workspace-secondary compact" onClick={()=>void load()} disabled={loading}><RefreshCw size={13}/> Refresh</button></div>
    {loading?<p>Loading liability balances…</p>:workspace&&<>
      <div className="payroll-liability-balances">
        <div><small>Employee deductions outstanding</small><strong>{money(workspace.employeeDeductionsOutstanding)}</strong></div>
        <div><small>Employer contributions outstanding</small><strong>{money(workspace.employerContributionsOutstanding)}</strong></div>
      </div>
      {canManage&&<div className="payroll-settlement-form">
        <h3>Record liability payment</h3>
        <p>This records a payment already completed outside EduManager. It debits the selected liability and credits the school's cash, bank or mobile-money account.</p>
        <div className="payroll-form-grid">
          <label>Liability type<select value={liabilityType} onChange={e=>setLiabilityType(e.target.value as typeof liabilityType)}><option value="employee_deductions">Employee deductions</option><option value="employer_contributions">Employer contributions</option></select></label>
          <label>Outstanding balance<input readOnly value={money(outstanding)}/></label>
          <label>Amount paid (MWK)<input type="number" min="0.01" max={outstanding} step="0.01" value={amount} onChange={e=>setAmount(e.target.value)}/></label>
          <label>Paid from<select value={paymentAccountId} onChange={e=>setPaymentAccountId(e.target.value)}><option value="">Select account</option>{workspace.paymentAccounts.map(a=><option key={a.id} value={a.id}>{a.accountCode} · {a.accountName}</option>)}</select></label>
          <label>Payment date<input type="date" value={paymentDate} onChange={e=>setPaymentDate(e.target.value)}/></label>
          <label>Payment reference<input maxLength={120} value={reference} onChange={e=>setReference(e.target.value)} placeholder="Bank or mobile-money reference"/></label>
        </div>
        <label className="payroll-payment-confirm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I confirm this payment has already been made to the relevant recipient.</label>
        <button className="workspace-primary" disabled={saving||!workspace.paymentAccounts.length||!paymentAccountId||!confirmed||!paymentDate||reference.trim().length<3||Number(amount)<=0||Number(amount)>outstanding} onClick={()=>void submit()}><Check size={14}/> Record settlement</button>
        {!workspace.paymentAccounts.length&&<p className="workspace-error">No eligible school cash, bank or mobile-money account is available.</p>}
      </div>}
      {workspace.payments.length>0&&<div className="workspace-table-wrap"><table><thead><tr><th>DATE</th><th>LIABILITY</th><th>AMOUNT</th><th>REFERENCE</th><th>LEDGER</th></tr></thead><tbody>{workspace.payments.map(p=><tr key={p.id}><td>{p.paymentDate}</td><td>{p.liabilityType==="employee_deductions"?"Employee deductions":"Employer contributions"}</td><td>{money(p.amount)}</td><td>{p.paymentReference}</td><td>{p.journalEntryId?"Posted":"Pending"}</td></tr>)}</tbody></table></div>}
      {!workspace.payments.length&&<div className="staff-empty"><Wallet size={18}/><span>No payroll liability settlements recorded.</span></div>}
    </>}
    {error&&<div className="workspace-error"><p>{error}</p></div>}
    {notice&&<div className="workspace-success"><p>{notice}</p></div>}
  </section>;
}
