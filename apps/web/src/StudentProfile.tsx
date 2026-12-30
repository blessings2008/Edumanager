import { useEffect, useMemo, useRef, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import type { FormEvent } from "react";
import { ArrowLeft, Pencil, Save, X, History, UserRound, GraduationCap, KeyRound, Copy } from "lucide-react";
import { supabase } from "./supabase";
import StudentGuardianManager from "./StudentGuardianManager";
import Finance from "./Finance";
import { localDate } from "./attendance-date";
import { Select } from "./SearchableSelect";
type ProfileClass = { id:string; name:string; stream:string|null; academic_year_id?:string; status?:string };
type ProfileYear = { id:string; name:string; status:string };
type Props = { finance?: { accessToken:string; canRead:boolean; canWrite:boolean; manualOnly:boolean; students:React.ComponentProps<typeof Finance>["students"]; enrolments:React.ComponentProps<typeof Finance>["enrolments"] }; studentId:string; schoolId:string; classes:ProfileClass[]; years:ProfileYear[]; canEdit?:boolean; onBack:()=>void; onUpdated?:()=>void };
type Row = Record<string,unknown>;
const editableFields = ["first_name","last_name","other_names","date_of_birth","admission_date","sex","nationality","district","traditional_authority","village","residential_address","student_phone","student_email","previous_school","status"] as const;
const statuses = ["applicant","active","transferred","withdrawn","graduated","archived"];
export default function StudentProfile({finance,studentId,schoolId,classes,years,canEdit=false,onBack,onUpdated}:Props) {
 const [student,setStudent]=useState<Row|null>(null),[guardians,setGuardians]=useState<Row[]>([]),[enrolments,setEnrolments]=useState<Row[]>([]);
 const [loading,setLoading]=useState(true),[error,setError]=useState(""),[editing,setEditing]=useState(false),[saving,setSaving]=useState(false),[notice,setNotice]=useState("");
 const [profileTab,setProfileTab]=useState<"overview"|"guardians"|"placement"|"fees">("overview");
 const loadSequence=useRef(0);
 const [selectedClassId,setSelectedClassId]=useState(""),[selectedYearId,setSelectedYearId]=useState(""),[classStartDate,setClassStartDate]=useState(localDate()),[classSaving,setClassSaving]=useState(false),[classError,setClassError]=useState("");
 const [issuingGuardianId,setIssuingGuardianId]=useState(""),[parentCode,setParentCode]=useState(""),[parentCodeError,setParentCodeError]=useState(""),[codeCopied,setCodeCopied]=useState(false);
 async function load(){
  const requestId=++loadSequence.current;
  if(!supabase){setError("Student records are unavailable.");setLoading(false);return;}
  setLoading(true);setError("");
  const [s,g,e]=await Promise.all([
   supabase.from("students").select("*").eq("id",studentId).eq("school_id",schoolId).maybeSingle(),
   supabase.from("student_guardians").select("guardian_id,relationship,is_primary,can_receive_sms,verified_at").eq("student_id",studentId).eq("school_id",schoolId),
   supabase.from("class_enrolments").select("class_id,academic_year_id,start_date,end_date,status").eq("student_id",studentId).eq("school_id",schoolId).order("start_date",{ascending:false})
  ]);
  if(requestId!==loadSequence.current)return;
  if(s.error||!s.data){setError("We couldn’t load this student’s profile. Check your student-record access and try again.");setLoading(false);return;}
  const relatedError=Boolean(g.error||e.error);
  const ids=(g.data??[]).map(x=>x.guardian_id as string);
  const gr=!relatedError&&ids.length?await supabase.from("guardians").select("id,full_name,phone,email").eq("school_id",schoolId).in("id",ids):{data:[],error:null};
  if(requestId!==loadSequence.current)return;
  setStudent(s.data as Row);
  setGuardians((g.data??[]).map(link=>({...link,...(gr.data??[]).find(person=>person.id===link.guardian_id)})) as Row[]);
  setEnrolments((e.data??[]) as Row[]);
  setError(relatedError||gr.error?"Student details loaded, but guardian contacts or class history could not be loaded. Refresh to try again.":"");
  const active=(e.data??[]).find(row=>row.status==="active");const activeYear=years.find(y=>y.status==="active");const yearId=active?.academic_year_id&&years.some(y=>y.id===active.academic_year_id&&y.status==="active")?String(active.academic_year_id):String(activeYear?.id??"");setSelectedYearId(yearId);setSelectedClassId(active?.academic_year_id===yearId?String(active?.class_id??""):"");const today=localDate();setClassStartDate(active?.start_date&&String(active.start_date)>today?String(active.start_date):today);setLoading(false);
 }
 useEffect(()=>{const requestId=loadSequence.current+1;void load().catch(()=>{if(loadSequence.current===requestId){setError("We couldn’t load this student’s profile.");setLoading(false);}});return()=>{loadSequence.current+=1;};},[studentId,schoolId]);
 const value=(key:string)=>typeof student?.[key]==="string"&&student[key]?String(student[key]):"Not provided";
 const activeEnrolment=useMemo(()=>enrolments.find(row=>row.status==="active"),[enrolments]);
 const availableClasses=classes.filter(item=>item.status!=="inactive"&&item.status!=="archived"&&item.academic_year_id===selectedYearId);
 async function saveDetails(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!supabase||!canEdit||!student)return;setSaving(true);setError("");setNotice("");
  const form=new FormData(event.currentTarget),updates:Row={};for(const key of editableFields){const raw=String(form.get(key)??"").trim();updates[key]=raw||null;}
  if(!updates.first_name||!updates.last_name){setSaving(false);setError("First name and last name are required.");return;}
  const {error:saveError}=await supabase.from("students").update(updates).eq("id",studentId).eq("school_id",schoolId);setSaving(false);
  if(saveError){setError(saveError.code==="42501"?"You do not have permission to edit this student.":"We couldn’t save the student record. Check the details and try again.");return;}
  setEditing(false);setNotice("Student details updated successfully.");await load();onUpdated?.();
 }
 async function issueParentCode(guardianId:string){
  if(!supabase||!canEdit||!window.confirm("Generate a new permanent access code for this guardian? Any previous code for this student and guardian will stop working immediately."))return;
  setIssuingGuardianId(guardianId);setParentCode("");setParentCodeError("");setCodeCopied(false);
  try{
   const {data:{session},error:sessionError}=await supabase.auth.getSession();
   if(sessionError||!session?.access_token)throw new Error("Your staff session has expired. Sign in again and retry.");
   const apiUrl=(import.meta.env.VITE_EDUMANAGER_API_URL||"https://edumanager-api-live.onrender.com").replace(/\/$/,"");
   const response=await fetch(`${apiUrl}/api/v1/schools/${schoolId}/students/${studentId}/guardians/${guardianId}/parent-access-code`,{
    method:"POST",headers:{Authorization:`Bearer ${session.access_token}`,Accept:"application/json"},cache:"no-store"
   });
   const body=await response.json().catch(()=>null) as {data?:{code?:string}}|null;
   if(!response.ok||typeof body?.data?.code!=="string")throw new Error(response.status===403?"You do not have permission to issue parent access codes.":"The access code could not be generated. Please try again.");
   setParentCode(body.data.code);
  }catch(error){setParentCodeError(error instanceof Error?error.message:"The access code could not be generated.");}
  finally{setIssuingGuardianId("");}
 }
 async function copyParentCode(){
  if(!parentCode)return;
  try{await navigator.clipboard.writeText(parentCode);setCodeCopied(true);}catch{setParentCodeError("Copy was blocked by this browser. Select and copy the code manually.");}
 }
 async function changeClass(){
  if(!supabase||!canEdit||!selectedClassId||!selectedYearId)return;setClassSaving(true);setClassError("");setNotice("");
  const {error:rpcError}=await supabase.rpc("change_student_class_enrolment",{p_school_id:schoolId,p_student_id:studentId,p_class_id:selectedClassId,p_academic_year_id:selectedYearId,p_start_date:classStartDate});
  setClassSaving(false);if(rpcError){setClassError(rpcError.message.includes("permission")?"You do not have permission to change this student’s class.":rpcError.message);return;}
  setNotice("Student class placement updated. Previous placement has been kept in the enrolment history.");await load();onUpdated?.();
 }
 const currentClass=classes.find(c=>c.id===activeEnrolment?.class_id);
 const currentYear=years.find(y=>y.id===activeEnrolment?.academic_year_id);
 const primaryGuardian=guardians.find(g=>g.is_primary===true);
 const displayDate=(raw:unknown)=>{
  if(typeof raw!=="string"||!raw)return "Not provided";
  const date=new Date(raw.length===10?raw+"T12:00:00Z":raw);
  return Number.isNaN(date.getTime())?raw:new Intl.DateTimeFormat("en-GB",{day:"numeric",month:"short",year:"numeric",timeZone:"Africa/Blantyre"}).format(date);
 };
 const fullName=student?[student.first_name,student.other_names,student.last_name].filter(Boolean).join(" "):"Student";
 return <section className="workspace-card student-profile-card">
  <button className="workspace-back-button" onClick={onBack}><ArrowLeft size={16}/> Back to student register</button>
  {loading?<WorkspaceContentSkeleton />:!student?<div className="workspace-error">{error||"Student not found."}</div>:<>
   {notice&&<div className="workspace-notice" role="status">{notice}<button onClick={()=>setNotice("")}><X size={15}/></button></div>}
   <div className="student-profile-heading"><div><span className="workspace-eyebrow">STUDENT PROFILE</span><h2>{fullName}</h2><p>{value("student_id_number")} · Admission No. {value("admission_number")}</p></div><div className="student-profile-actions"><span className={"record-status status-"+String(student.status)}>{String(student.status)}</span>{canEdit&&!editing&&<button className="workspace-primary compact" onClick={()=>setEditing(true)}><Pencil size={14}/> Edit profile</button>}</div></div>
   {error&&<div className="workspace-form-error" role="alert">{error}</div>}
   {!editing&&<nav aria-label="Student profile sections" className="student-profile-actions">{(["overview","guardians","placement",...(finance?.canRead ? ["fees" as const] : [])] as const).map(tab=><button key={tab} type="button" className={profileTab===tab?"workspace-primary compact":"workspace-secondary"} aria-current={profileTab===tab?"page":undefined} onClick={()=>setProfileTab(tab)}>{tab==="overview"?"Overview":tab==="guardians"?"Guardians":tab==="fees"?"Fee management":"Class placement"}</button>)}</nav>}
   {!editing&&profileTab==="overview"&&<div className="student-profile-grid" aria-label="Student at a glance">
    <article><h3><GraduationCap size={15}/> Current class</h3><p>{currentClass?currentClass.name+(currentClass.stream?" · "+currentClass.stream:""):"No active placement"}</p><small>{currentYear?.name??"Academic year not set"}</small></article>
    <article><h3><UserRound size={15}/> Primary guardian</h3><p>{String(primaryGuardian?.full_name??"Not assigned")}</p><small>{primaryGuardian?String(primaryGuardian.phone??"No phone provided"):"Add a guardian below"}</small></article>
    <article><h3><History size={15}/> Admission</h3><p>{displayDate(student.admission_date)}</p><small>{value("admission_number")}</small></article>
   </div>}
   {editing?<form className="student-edit-form" onSubmit={saveDetails}>
    <div className="workspace-form-section"><strong>Personal information</strong><span>Student ID and admission number are permanent identifiers and cannot be edited.</span></div>
    <div className="workspace-form-row"><label>First name *<input name="first_name" required maxLength={80} defaultValue={String(student.first_name??"")}/></label><label>Last name *<input name="last_name" required maxLength={80} defaultValue={String(student.last_name??"")}/></label></div>
    <label>Other names<input name="other_names" maxLength={100} defaultValue={String(student.other_names??"")}/></label>
    <div className="workspace-form-row"><label>Date of birth<input name="date_of_birth" type="date" defaultValue={String(student.date_of_birth??"")}/></label><label>Admission date<input name="admission_date" type="date" required defaultValue={String(student.admission_date??"")}/></label></div>
    <div className="workspace-form-row"><label>Sex<Select name="sex" defaultValue={String(student.sex??"")}><option value="">Not specified</option><option>Female</option><option>Male</option><option>Prefer not to say</option></Select></label><label>Nationality<input name="nationality" maxLength={80} defaultValue={String(student.nationality??"")}/></label></div>
    <div className="workspace-form-section"><strong>Home and contact</strong></div>
    <div className="workspace-form-row"><label>District<input name="district" maxLength={80} defaultValue={String(student.district??"")}/></label><label>Traditional authority<input name="traditional_authority" maxLength={100} defaultValue={String(student.traditional_authority??"")}/></label></div>
    <div className="workspace-form-row"><label>Village / area<input name="village" maxLength={100} defaultValue={String(student.village??"")}/></label><label>Residential address<input name="residential_address" maxLength={200} defaultValue={String(student.residential_address??"")}/></label></div>
    <div className="workspace-form-row"><label>Student phone<input name="student_phone" type="tel" maxLength={40} defaultValue={String(student.student_phone??"")}/></label><label>Student email<input name="student_email" type="email" maxLength={254} defaultValue={String(student.student_email??"")}/></label></div>
    <label>Previous school<input name="previous_school" maxLength={160} defaultValue={String(student.previous_school??"")}/></label>
    <div className="workspace-form-section"><strong>Student status</strong><span>Changing status does not delete the student record or permanent identifiers.</span></div>
    <label>Status<Select name="status" defaultValue={String(student.status)}>{statuses.map(status=><option key={status} value={status}>{status.charAt(0).toUpperCase()+status.slice(1)}</option>)}</Select></label>
    <div className="workspace-modal-actions"><button type="button" className="workspace-secondary" onClick={()=>{setEditing(false);setError("");}}>Cancel</button><button type="submit" className="workspace-primary" disabled={saving}>{saving?"Saving…":<><Save size={15}/> Save changes</>}</button></div>
   </form>:profileTab==="overview"?<div className="student-profile-grid">
    <article><h3>Personal information</h3><dl><dt>Date of birth</dt><dd>{displayDate(student.date_of_birth)}</dd><dt>Sex</dt><dd>{value("sex")}</dd><dt>Nationality</dt><dd>{value("nationality")}</dd><dt>Admission date</dt><dd>{displayDate(student.admission_date)}</dd><dt>Previous school</dt><dd>{value("previous_school")}</dd></dl></article>
    <article><h3>Home and contact</h3><dl><dt>District</dt><dd>{value("district")}</dd><dt>Traditional authority</dt><dd>{value("traditional_authority")}</dd><dt>Village / area</dt><dd>{value("village")}</dd><dt>Residential address</dt><dd>{value("residential_address")}</dd><dt>Phone</dt><dd>{value("student_phone")}</dd><dt>Email</dt><dd>{value("student_email")}</dd></dl></article>
    <article><h3><UserRound size={15}/> Parents and guardians</h3>{guardians.length?guardians.map(g=><div className="student-guardian-card" key={String(g.guardian_id)}><strong>{String(g.full_name??"Guardian")}</strong><small>{String(g.relationship??"Parent / Guardian")}{g.is_primary?" · Primary":" · Alternative contact"}</small><span>{String(g.phone??"No phone provided")}</span><span>{String(g.email??"No email provided")}</span>{canEdit&&<button type="button" className="workspace-secondary parent-code-button" disabled={issuingGuardianId===String(g.guardian_id)} onClick={()=>void issueParentCode(String(g.guardian_id))}><KeyRound size={14}/>{issuingGuardianId===String(g.guardian_id)?"Generating…":"Generate one-time PIN setup code"}</button>}</div>):<p>No guardian details have been recorded.</p>}{parentCode&&<div className="parent-code-reveal"><strong>One-time Parent PIN Setup Code</strong><code>{parentCode}</code><p>Give this one-time code to the guardian securely. They will use it once to create their own 4–8 digit PIN. It will not be shown again, and any previous code for this guardian and student has been revoked.</p><button type="button" className="workspace-secondary" onClick={()=>void copyParentCode()}><Copy size={14}/>{codeCopied?"Copied":"Copy code"}</button><button type="button" className="workspace-secondary" onClick={()=>setParentCode("")}>Hide code</button></div>}{parentCodeError&&<div className="workspace-form-error" role="alert">{parentCodeError}</div>}</article>
    <article><h3><History size={15}/> Class history</h3>{enrolments.length?enrolments.map((e,i)=>{const c=classes.find(x=>x.id===e.class_id);const y=years.find(x=>x.id===e.academic_year_id);return <div className="student-guardian-card" key={i}><strong>{c?.name??"Class"}{c?.stream?" · "+c.stream:""}</strong><small>{y?.name??"Academic year"}</small><span>{displayDate(e.start_date)}{e.end_date?" – "+displayDate(e.end_date):e.status==="active"?" – Present":""}</span><span>{String(e.status)}</span></div>;}):<p>No class enrolment history is available.</p>}</article>
   </div>:null}
   {!editing&&profileTab==="fees"&&finance?.canRead&&<Finance key={`${schoolId}:${studentId}`} schoolId={schoolId} studentScopeId={studentId} accessToken={finance.accessToken} canRead={finance.canRead} canWrite={finance.canWrite} manualOnly={finance.manualOnly} students={finance.students} years={years} classes={classes} enrolments={finance.enrolments}/>}
   {!editing&&profileTab==="guardians"&&<StudentGuardianManager key={studentId} studentId={studentId} schoolId={schoolId} guardians={guardians} canEdit={canEdit} onSaved={()=>{setParentCode("");setParentCodeError("");setNotice("Guardian records updated successfully.");void load();onUpdated?.();}}/>}
   {canEdit&&!editing&&profileTab==="placement"&&student.status==="active"&&<section className="student-placement-panel"><div><h3><GraduationCap size={16}/> Update class placement</h3><p>Move the student to another class while keeping the previous enrolment in the history.</p></div><div className="workspace-form-row"><label>Academic year<Select value={selectedYearId} onChange={e=>{setSelectedYearId(e.target.value);setSelectedClassId("");}}><option value="">Select year</option>{years.filter(y=>y.status==="active").map(y=><option key={y.id} value={y.id}>{y.name}</option>)}</Select></label><label>Class<Select value={selectedClassId} onChange={e=>setSelectedClassId(e.target.value)}><option value="">Select class</option>{availableClasses.map(c=><option key={c.id} value={c.id}>{c.name}{c.stream?" · "+c.stream:""}</option>)}</Select></label></div><label>Effective date<input type="date" value={classStartDate} onChange={e=>setClassStartDate(e.target.value)}/></label>{classError&&<div className="workspace-form-error">{classError}</div>}<button className="workspace-primary compact" onClick={changeClass} disabled={classSaving||!selectedClassId||!selectedYearId||selectedClassId===String(activeEnrolment?.class_id??"")}>{classSaving?"Updating placement…":"Save class placement"}</button></section>}
  </>}
 </section>;
}
