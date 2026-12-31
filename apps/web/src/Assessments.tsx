import { useCallback, useEffect, useMemo, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import type { FormEvent } from "react";
import { ClipboardList, Plus, ArrowLeft, RefreshCw, BookOpen, Users, Save, Send, LockKeyhole, RotateCcw, ShieldCheck, X, Pencil, Trash2, Download } from "lucide-react";
import { supabase } from "./supabase";
import "./assessments.css";
import { downloadExcelReport } from "./excel-export";
import { Select } from "./SearchableSelect";

type AcademicYear = { id: string; name: string; status: string };
type AcademicTerm = { id: string; name: string; academic_year_id: string; starts_on: string | null; ends_on: string | null; status: string };
type SchoolClass = { id: string; name: string; stream: string | null; status: string; academic_year_id?: string };
type Assessment = {
  assessment_id: string; academic_year_id: string; academic_year_name: string; term_id: string; term_name: string;
  class_id: string; class_name: string; stream: string | null; subject_id: string; subject_code: string;
  subject_name: string; title: string; assessment_type: string; assessment_date: string; total_marks: number;
  assessment_status: "draft" | "published"; published_at: string | null; score_count: number; roster_count: number;
};
type ClassSubject = { assignment_id: string; academic_year_id: string; class_id: string; subject_id: string; subject_code: string; subject_name: string };
type RegisterRow = { student_id: string; student_id_number: string; admission_number: string; student_name: string; score_status: string | null; marks: number | null; remarks: string | null };
type ScoreEntry = { student_id: string; student_id_number: string; admission_number: string; student_name: string; score_status: "pending" | "scored" | "absent" | "exempt"; marks: string; remarks: string };
type AssessmentDraft = { academic_year_id: string; term_id: string; class_id: string; subject_id: string; title: string; assessment_type: string; assessment_date: string; total_marks: string };
type GradeBand = { grade_band_id: string; grade_code: string; label: string; min_percentage: number; max_percentage: number; sort_order: number; remark: string };
const assessmentTypes = [
  { value: "quiz", label: "Quiz" }, { value: "test", label: "Test" },
  { value: "assignment", label: "Assignment" }, { value: "project", label: "Project" },
  { value: "practical", label: "Practical" }, { value: "examination", label: "Examination" },
];
function dateLabel(value: string) { return new Date(value + "T00:00:00").toLocaleDateString(undefined,{day:"numeric",month:"short",year:"numeric"}); }
function percent(marks: number, total: number) { return total>0 ? Math.round((marks/total)*1000)/10 : 0; }
function gradeForPercent(value:number,bands:GradeBand[]) { return bands.find((band)=>value>=band.min_percentage&&value<=band.max_percentage)?.grade_code??"—"; }

export default function Assessments({ schoolId, years, terms, classes, canWrite, canManage, onNotify, onOpenStudent }: {
  schoolId: string; years: AcademicYear[]; terms: AcademicTerm[]; classes: SchoolClass[];
  canWrite: boolean; canManage: boolean; onNotify: (message: string) => void; onOpenStudent?: (studentId: string) => void;
}) {
  const [assessments, setAssessments] = useState<Assessment[]>([]);
  const [classSubjects, setClassSubjects] = useState<ClassSubject[]>([]);
  const [gradeBands, setGradeBands] = useState<GradeBand[]>([]);
  const [gradeScaleLoading, setGradeScaleLoading] = useState(false);
  const [gradeScaleSaving, setGradeScaleSaving] = useState(false);
  const [gradeScaleError, setGradeScaleError] = useState("");
  const [gradeDraft, setGradeDraft] = useState({ grade_band_id: "", grade_code: "", label: "", min_percentage: "", max_percentage: "", sort_order: "1", remark: "" });
  const [selectedYearId, setSelectedYearId] = useState(years.find((item)=>item.status==="active")?.id??years[0]?.id??"");
  const [assessmentSearch, setAssessmentSearch] = useState("");
  const [assessmentView, setAssessmentView] = useState<"all"|"pending"|"draft"|"published">("all");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [selectedAssessmentId, setSelectedAssessmentId] = useState<string | null>(null);
  const [register, setRegister] = useState<ScoreEntry[]>([]);
  const [registerLoading, setRegisterLoading] = useState(false);
  const [registerSearch, setRegisterSearch] = useState("");
  const [reopenReason, setReopenReason] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<AssessmentDraft>({
    academic_year_id: "", term_id: "", class_id: "", subject_id: "", title: "",
    assessment_type: "test", assessment_date: "", total_marks: "100",
  });

  const activeTerms = useMemo(()=>terms.filter((item)=>item.academic_year_id===draft.academic_year_id),[terms,draft.academic_year_id]);
  const activeClasses = useMemo(()=>classes.filter((item)=>item.status==="active"&&item.academic_year_id===draft.academic_year_id),[classes,draft.academic_year_id]);
  const assignedSubjects = useMemo(()=>classSubjects.filter((item)=>item.academic_year_id===draft.academic_year_id&&item.class_id===draft.class_id),[classSubjects,draft.academic_year_id,draft.class_id]);
  const selectedAssessment = assessments.find((item)=>item.assessment_id===selectedAssessmentId)??null;
  const filteredRegister = useMemo(() => {
    const query = registerSearch.trim().toLocaleLowerCase();
    if (!query) return register;
    return register.filter((item) => [item.student_name, item.student_id_number, item.admission_number]
      .some((value) => value.toLocaleLowerCase().includes(query)));
  }, [register, registerSearch]);
  const listAssessments = useMemo(() => assessments.filter((item) =>
    (!selectedYearId || item.academic_year_id === selectedYearId)
    && (assessmentView === "all" || (assessmentView === "pending" ? item.assessment_status === "draft" && item.score_count < item.roster_count : item.assessment_status === assessmentView))
    && [item.title,item.class_name,item.stream ?? "",item.subject_code,item.subject_name,item.term_name]
      .join(" ").toLocaleLowerCase().includes(assessmentSearch.trim().toLocaleLowerCase())
  ), [assessments,selectedYearId,assessmentView,assessmentSearch]);

  const load = useCallback(async()=>{
    if(!supabase){setError("Secure assessment records are unavailable.");setLoading(false);return;}
    setLoading(true);setError("");
    const [assessmentResult,subjectResult]=await Promise.all([
      supabase.rpc("get_school_assessments",{p_school_id:schoolId,p_academic_year_id:selectedYearId||null,p_term_id:null,p_class_id:null}),
      supabase.rpc("get_school_class_subjects",{p_school_id:schoolId,p_academic_year_id:selectedYearId||null}),
    ]);
    if(assessmentResult.error||subjectResult.error){
      setError(assessmentResult.error?.message||subjectResult.error?.message||"Assessment records could not be loaded.");
      setAssessments([]);setClassSubjects([]);
    }else{
      setAssessments((assessmentResult.data??[]) as Assessment[]);
      setClassSubjects((subjectResult.data??[]) as ClassSubject[]);
    }
    setLoading(false);
  },[schoolId,selectedYearId]);

  const loadGradeBands = useCallback(async()=>{
    if(!supabase){setGradeScaleError("Secure grading-scale records are unavailable.");return;}
    setGradeScaleLoading(true);setGradeScaleError("");
    const {data,error:gradeError}=await supabase.rpc("get_school_grade_bands",{p_school_id:schoolId});
    if(gradeError){setGradeScaleError(gradeError.message||"School grading scale could not be loaded.");setGradeBands([]);}
    else setGradeBands((data??[]) as GradeBand[]);
    setGradeScaleLoading(false);
  },[schoolId]);

  const loadRegister = useCallback(async()=>{
    if(!supabase||!selectedAssessmentId){setRegister([]);return;}
    setRegisterLoading(true);setError("");
    const {data,error:registerError}=await supabase.rpc("get_school_assessment_register",{p_school_id:schoolId,p_assessment_id:selectedAssessmentId});
    if(registerError){setError(registerError.message||"Assessment register could not be loaded.");setRegister([]);}
    else setRegister(((data??[]) as RegisterRow[]).map((item)=>({
      ...item,score_status:(item.score_status as ScoreEntry["score_status"])||"pending",
      marks:item.marks===null?"":String(item.marks),remarks:item.remarks??"",
    })));
    setRegisterLoading(false);
  },[schoolId,selectedAssessmentId]);

  useEffect(()=>{setSelectedYearId(years.find((item)=>item.status==="active")?.id??years[0]?.id??"");},[schoolId,years]);
  useEffect(()=>{void load();},[load]);
  useEffect(()=>{void loadGradeBands();},[loadGradeBands]);
  useEffect(()=>{
    if(!supabase||!formOpen||!draft.academic_year_id)return;
    void supabase.rpc("get_school_class_subjects",{p_school_id:schoolId,p_academic_year_id:draft.academic_year_id})
      .then(({data,error:assignmentError})=>{
        if(assignmentError){setError(assignmentError.message||"Class subjects could not be loaded.");return;}
        setClassSubjects((data??[]) as ClassSubject[]);
      });
  },[schoolId,formOpen,draft.academic_year_id]);
  useEffect(()=>{void loadRegister();},[loadRegister]);
  useEffect(()=>{
    if(!activeTerms.some((item)=>item.id===draft.term_id))setDraft((current)=>({...current,term_id:activeTerms[0]?.id??"",assessment_date:activeTerms[0]?.starts_on??""}));
  },[activeTerms,draft.term_id]);
  useEffect(()=>{
    if(!activeClasses.some((item)=>item.id===draft.class_id))setDraft((current)=>({...current,class_id:activeClasses[0]?.id??""}));
  },[activeClasses,draft.class_id]);
  useEffect(()=>{
    if(!assignedSubjects.some((item)=>item.subject_id===draft.subject_id))setDraft((current)=>({...current,subject_id:assignedSubjects[0]?.subject_id??""}));
  },[assignedSubjects,draft.subject_id]);

  const openCreate=()=>{
    const yearId=selectedYearId||years.find((item)=>item.status==="active")?.id||years[0]?.id||"";
    const term=terms.find((item)=>item.academic_year_id===yearId);
    const schoolClass=classes.find((item)=>item.academic_year_id===yearId&&item.status==="active");
    const subject=classSubjects.find((item)=>item.academic_year_id===yearId&&item.class_id===schoolClass?.id);
    setDraft({
      academic_year_id:yearId,term_id:term?.id??"",class_id:schoolClass?.id??"",
      subject_id:subject?.subject_id??"",title:"",assessment_type:"test",
      assessment_date:term?.starts_on??"",total_marks:"100",
    });
    setError("");setFormOpen(true);
  };

  const createAssessment=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();if(!supabase||!canWrite)return;
    setSaving(true);setError("");
    const {data,error:createError}=await supabase.rpc("save_school_assessment",{
      p_school_id:schoolId,p_assessment_id:null,p_academic_year_id:draft.academic_year_id,
      p_term_id:draft.term_id,p_class_id:draft.class_id,p_subject_id:draft.subject_id,
      p_title:draft.title.trim(),p_assessment_type:draft.assessment_type,
      p_assessment_date:draft.assessment_date,p_total_marks:Number(draft.total_marks),
    });
    setSaving(false);
    if(createError){setError(createError.message||"Assessment could not be created.");return;}
    setFormOpen(false);onNotify("Assessment created as a draft.");
    await load();setSelectedAssessmentId(data as string);
  };

  const updateScore=(studentId:string,patch:Partial<ScoreEntry>)=>{
    setRegister((current)=>current.map((item)=>item.student_id===studentId?{...item,...patch}:item));
  };

  const saveScores=async(publish:boolean)=>{
    if(!supabase||!canWrite||!selectedAssessment)return;
    setSaving(true);setError("");
    const payload=register.map((item)=>({
      student_id:item.student_id,score_status:item.score_status,
      marks:item.score_status==="scored"?(item.marks.trim()===""?null:Number(item.marks)):null,
      remarks:item.remarks.trim()||null,
    }));
    const {error:saveError}=await supabase.rpc("save_school_assessment_scores",{
      p_school_id:schoolId,p_assessment_id:selectedAssessment.assessment_id,
      p_scores:payload,p_publish:publish,
    });
    setSaving(false);
    if(saveError){setError(saveError.message||"Assessment results could not be saved.");return;}
    onNotify(publish?"Assessment results published.":"Assessment scores saved as a draft.");
    await load();await loadRegister();
  };

  const saveGradeBand=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();
    if(!supabase||!canWrite)return;
    const min=Number(gradeDraft.min_percentage),max=Number(gradeDraft.max_percentage),order=Number(gradeDraft.sort_order);
    if(!gradeDraft.grade_code.trim()||!gradeDraft.label.trim()||!Number.isFinite(min)||!Number.isFinite(max)||!Number.isInteger(order)){
      setGradeScaleError("Enter a grade code, label, valid percentage range and whole-number order.");return;
    }
    setGradeScaleSaving(true);setGradeScaleError("");
    const {error:saveError}=await supabase.rpc("save_school_grade_band",{
      p_school_id:schoolId,p_grade_band_id:gradeDraft.grade_band_id||null,
      p_grade_code:gradeDraft.grade_code,p_label:gradeDraft.label,
      p_min_percentage:min,p_max_percentage:max,p_sort_order:order,p_remark:gradeDraft.remark,
    });
    setGradeScaleSaving(false);
    if(saveError){setGradeScaleError(saveError.message||"The grade band could not be saved.");return;}
    onNotify("School grading scale updated.");
    setGradeDraft({grade_band_id:"",grade_code:"",label:"",min_percentage:"",max_percentage:"",sort_order:String(gradeBands.length+1),remark:""});
    await loadGradeBands();
  };

  const deleteGradeBand=async(id:string)=>{
    if(!supabase||!canWrite)return;
    setGradeScaleSaving(true);setGradeScaleError("");
    const {error:deleteError}=await supabase.rpc("delete_school_grade_band",{p_school_id:schoolId,p_grade_band_id:id});
    setGradeScaleSaving(false);
    if(deleteError){setGradeScaleError(deleteError.message||"The grade band could not be deleted.");return;}
    onNotify("Grade band deleted.");
    if(gradeDraft.grade_band_id===id)setGradeDraft({grade_band_id:"",grade_code:"",label:"",min_percentage:"",max_percentage:"",sort_order:"1",remark:""});
    await loadGradeBands();
  };

  const reopenAssessment=async()=>{
    if(!supabase||!canManage||!selectedAssessment)return;
    setSaving(true);setError("");
    const {error:reopenError}=await supabase.rpc("reopen_school_assessment",{p_school_id:schoolId,p_assessment_id:selectedAssessment.assessment_id,p_reason:reopenReason.trim()});
    setSaving(false);
    if(reopenError){setError(reopenError.message||"Published assessment could not be reopened.");return;}
    setReopenReason("");
    onNotify("Assessment reopened for correction. The reason was recorded in the audit history.");
    await load();await loadRegister();
  };

  const exportAssessmentExcel=()=>{
    if(!selectedAssessment||register.length===0)return;
    const rows=register.map(item=>{
      const scored=item.score_status==="scored"&&item.marks.trim()!=="";
      const percentage=scored?percent(Number(item.marks),Number(selectedAssessment.total_marks)):null;
      return [item.student_name,item.student_id_number,item.admission_number,item.score_status,
        scored?Number(item.marks):"",percentage??"",percentage===null?"":gradeForPercent(percentage,gradeBands),item.remarks||""] as (string|number)[];
    });
    const scoredCount=register.filter(item=>item.score_status==="scored"&&item.marks.trim()!=="").length;
    downloadExcelReport({
      fileName:`edumanager-results-${selectedAssessment.assessment_id}.xlsx`,
      title:"Assessment results register",
      subtitle:`${selectedAssessment.title} · ${selectedAssessment.class_name}${selectedAssessment.stream?" · "+selectedAssessment.stream:""} · ${selectedAssessment.subject_name} · ${selectedAssessment.term_name} · ${selectedAssessment.academic_year_name}`,
      sheets:[{
        name:"Results",
        headers:["Student","Student ID","Admission number","Result status",`Marks / ${selectedAssessment.total_marks}`,"Percentage","Grade","Remarks"],
        rows,
        widths:[28,20,20,17,16,14,12,36],
        totals:["REGISTER SUMMARY","","",`${scoredCount} scored / ${register.length} students`,"","","",""],
      }],
    });
  };

  if(selectedAssessment)return <>
    <div className="assessment-detail-heading"><button className="workspace-secondary" onClick={()=>setSelectedAssessmentId(null)}><ArrowLeft size={14}/> Back to assessments</button><div><span className={"record-status status-"+selectedAssessment.assessment_status}>{selectedAssessment.assessment_status}</span><h2>{selectedAssessment.title}</h2><p>{selectedAssessment.class_name}{selectedAssessment.stream?" · "+selectedAssessment.stream:""} · {selectedAssessment.subject_code} {selectedAssessment.subject_name} · {selectedAssessment.term_name}</p></div></div>
    {error&&<div className="workspace-error"><strong>Assessment needs attention</strong><p>{error}</p></div>}
    <section className="workspace-card assessment-register-card"><div className="workspace-card-heading"><div><h2>Assessment register</h2><p>{dateLabel(selectedAssessment.assessment_date)} · Total marks: {selectedAssessment.total_marks}</p></div><div className="assessment-register-actions"><button className="workspace-secondary" disabled={registerLoading||register.length===0} onClick={exportAssessmentExcel}><Download size={14}/> Export Excel</button>{selectedAssessment.assessment_status==="draft"&&canWrite&&<><button className="workspace-secondary" disabled={saving||register.length===0} onClick={()=>void saveScores(false)}><Save size={14}/> Save draft</button><button className="workspace-primary" disabled={saving||register.length===0} onClick={()=>void saveScores(true)}><Send size={14}/> Publish results</button></>}{selectedAssessment.assessment_status==="published"&&<><span className="assessment-locked"><LockKeyhole size={13}/> Results locked</span>{canManage&&<div className="assessment-reopen-control"><label>Reason for reopening<input value={reopenReason} onChange={(event)=>setReopenReason(event.target.value)} minLength={10} maxLength={1000} placeholder="Explain the correction required (at least 10 characters)"/></label><button className="workspace-secondary" disabled={saving||reopenReason.trim().length<10} onClick={()=>void reopenAssessment()}><RotateCcw size={14}/> Reopen results</button></div>}</>}</div></div>
      {!registerLoading&&register.length>0&&<label className="assessment-register-search">Find student<input type="search" value={registerSearch} onChange={(event)=>setRegisterSearch(event.target.value)} placeholder="Search by student name, student ID or admission number" aria-label="Search students by name, student ID or admission number"/></label>}{registerLoading?<WorkspaceContentSkeleton />:register.length?<>{filteredRegister.length?<div className="workspace-table-wrap"><table><thead><tr><th>STUDENT</th><th>STUDENT ID</th><th>ADMISSION NO.</th><th>RESULT STATUS</th><th>MARKS / {selectedAssessment.total_marks}</th><th>PERCENTAGE</th><th>GRADE</th><th>REMARKS</th></tr></thead><tbody>{filteredRegister.map((item)=><tr key={item.student_id}><td>{onOpenStudent ? <button type="button" className="assessment-student-link" onClick={() => onOpenStudent(item.student_id)}>{item.student_name}</button> : <strong>{item.student_name}</strong>}</td><td>{item.student_id_number||"—"}</td><td>{item.admission_number}</td><td>{selectedAssessment.assessment_status==="draft"&&canWrite?<Select className="assessment-cell-select" value={item.score_status} onChange={(event)=>updateScore(item.student_id,{score_status:event.target.value as ScoreEntry["score_status"],marks:event.target.value==="scored"?item.marks:""})}><option value="pending">Pending</option><option value="scored">Scored</option><option value="absent">Absent</option><option value="exempt">Exempt</option></Select>:<span className="assessment-result-status">{item.score_status||"Pending"}</span>}</td><td>{selectedAssessment.assessment_status==="draft"&&canWrite?<input className="assessment-mark-input" type="number" min="0" max={selectedAssessment.total_marks} step="0.01" disabled={item.score_status!=="scored"} value={item.marks} onChange={(event)=>updateScore(item.student_id,{marks:event.target.value})}/>:item.score_status==="scored"?item.marks:"—"}</td><td>{item.score_status==="scored"&&item.marks!==""?percent(Number(item.marks),Number(selectedAssessment.total_marks))+"%":"—"}</td><td>{item.score_status==="scored"&&item.marks!==""?gradeForPercent(percent(Number(item.marks),Number(selectedAssessment.total_marks)),gradeBands):"—"}</td><td>{selectedAssessment.assessment_status==="draft"&&canWrite?<input className="assessment-remark-input" maxLength={500} value={item.remarks} onChange={(event)=>updateScore(item.student_id,{remarks:event.target.value})}/>:item.remarks||"—"}</td></tr>)}</tbody></table></div>:<div className="assessment-empty"><Users size={20}/><strong>No students match this search</strong><span>Try a different name, student ID or admission number.</span></div>}</>:<div className="assessment-empty"><Users size={20}/><strong>No active students in this class</strong><span>Register students and create their active class placements before entering results.</span></div>}
      <div className="assessment-results-note"><ShieldCheck size={15}/> Percentages are calculated from raw marks. Letter grades use only the school's configured percentage bands.</div>
    </section>
  </>;

  return <>
    <div className="assessment-summary"><div><span><ClipboardList size={18}/></span><div><strong>Assessments & results</strong><p>{listAssessments.length} assessments in the selected academic year</p></div></div>{canWrite&&<button className="workspace-primary" disabled={years.length===0} onClick={openCreate}><Plus size={15}/> Create assessment</button>}</div>
    <div className="assessment-list-search"><label htmlFor="assessment-search">Search assessments</label><input id="assessment-search" type="search" value={assessmentSearch} onChange={(event)=>setAssessmentSearch(event.target.value)} placeholder="Search title, class, subject or term"/></div><div className="assessment-list-filters" role="group" aria-label="Assessment status filter"><button type="button" aria-pressed={assessmentView==="all"} onClick={()=>setAssessmentView("all")}>All assessments</button><button type="button" aria-pressed={assessmentView==="pending"} onClick={()=>setAssessmentView("pending")}>Pending marks</button><button type="button" aria-pressed={assessmentView==="draft"} onClick={()=>setAssessmentView("draft")}>Draft</button><button type="button" aria-pressed={assessmentView==="published"} onClick={()=>setAssessmentView("published")}>Published</button></div><div className="assessment-list-toolbar"><label>Academic year<Select value={selectedYearId} onChange={(event)=>setSelectedYearId(event.target.value)}><option value="">All academic years</option>{years.map((item)=><option key={item.id} value={item.id}>{item.name}</option>)}</Select></label><button className="workspace-secondary" onClick={()=>void load()}><RefreshCw size={14}/> Refresh</button></div>
    {error&&<div className="workspace-error"><strong>Assessment records need attention</strong><p>{error}</p></div>}
    <section className="workspace-card">{loading?<WorkspaceContentSkeleton />:listAssessments.length?<div className="assessment-list">{listAssessments.map((item)=><article key={item.assessment_id}><div className="assessment-list-icon"><BookOpen size={17}/></div><div className="assessment-list-main"><strong>{item.title}</strong><p>{item.class_name}{item.stream?" · "+item.stream:""} · {item.subject_code} {item.subject_name}</p><small>{item.term_name} · {dateLabel(item.assessment_date)} · {item.assessment_type}</small></div><div className="assessment-list-meta"><span className={"record-status status-"+item.assessment_status}>{item.assessment_status}</span><small>{item.score_count}/{item.roster_count} results</small></div><button className="workspace-secondary" onClick={()=>setSelectedAssessmentId(item.assessment_id)}>Open register</button></article>)}</div>:<div className="assessment-empty"><ClipboardList size={20}/><strong>No assessments yet</strong><span>Create a term-based assessment for a subject assigned to a class.</span></div>}</section>
    <section className="workspace-card assessment-grade-scale">
      <div className="workspace-card-heading"><div><h2>School grading scale</h2><p>Define percentage bands used to show letter grades in published parent results.</p></div><span className="assessment-grade-count">{gradeBands.length} bands</span></div>
      {gradeScaleError&&<div className="workspace-form-error">{gradeScaleError}</div>}
      {gradeScaleLoading?<WorkspaceContentSkeleton />:gradeBands.length?<div className="assessment-grade-list">{gradeBands.map((band)=><div className="assessment-grade-row" key={band.grade_band_id}><div><strong>{band.grade_code} · {band.label}</strong><small>{band.min_percentage}%–{band.max_percentage}%{band.remark ? " · "+band.remark : ""}</small></div>{canWrite&&<div className="assessment-grade-actions"><button type="button" className="workspace-secondary" aria-label={"Edit "+band.grade_code} onClick={()=>setGradeDraft({grade_band_id:band.grade_band_id,grade_code:band.grade_code,label:band.label,min_percentage:String(band.min_percentage),max_percentage:String(band.max_percentage),sort_order:String(band.sort_order),remark:band.remark})}><Pencil size={13}/></button><button type="button" className="workspace-secondary" aria-label={"Delete "+band.grade_code} disabled={gradeScaleSaving} onClick={()=>void deleteGradeBand(band.grade_band_id)}><Trash2 size={13}/></button></div>}</div>)}</div>:<div className="assessment-empty"><BookOpen size={18}/><strong>No grading bands configured</strong><span>Published results will show percentages without letter grades until the school defines its scale.</span></div>}
      {canWrite&&<form className="assessment-grade-form" onSubmit={saveGradeBand}><label>Grade code<input required maxLength={12} value={gradeDraft.grade_code} onChange={(event)=>setGradeDraft({...gradeDraft,grade_code:event.target.value})} placeholder="e.g. A"/></label><label>Grade label<input required maxLength={80} value={gradeDraft.label} onChange={(event)=>setGradeDraft({...gradeDraft,label:event.target.value})} placeholder="e.g. Excellent"/></label><label>Minimum %<input required type="number" min="0" max="100" step="0.01" value={gradeDraft.min_percentage} onChange={(event)=>setGradeDraft({...gradeDraft,min_percentage:event.target.value})}/></label><label>Maximum %<input required type="number" min="0" max="100" step="0.01" value={gradeDraft.max_percentage} onChange={(event)=>setGradeDraft({...gradeDraft,max_percentage:event.target.value})}/></label><label>Display order<input required type="number" min="1" step="1" value={gradeDraft.sort_order} onChange={(event)=>setGradeDraft({...gradeDraft,sort_order:event.target.value})}/></label><label>Remark (optional)<input maxLength={240} value={gradeDraft.remark} onChange={(event)=>setGradeDraft({...gradeDraft,remark:event.target.value})} placeholder="Short description"/></label><div className="assessment-grade-form-actions"><button className="workspace-primary" type="submit" disabled={gradeScaleSaving}>{gradeScaleSaving?"Saving…":gradeDraft.grade_band_id?"Update grade band":"Add grade band"}</button>{gradeDraft.grade_band_id&&<button className="workspace-secondary" type="button" onClick={()=>setGradeDraft({grade_band_id:"",grade_code:"",label:"",min_percentage:"",max_percentage:"",sort_order:String(gradeBands.length+1),remark:""})}>Cancel edit</button>}</div></form>}
      {!canWrite&&<p className="assessment-results-note"><ShieldCheck size={15}/> Only staff with academic write permission can change the school's grading scale.</p>}
    </section>
    <div className="assessment-results-note"><ShieldCheck size={15}/> Percentages are calculated from raw marks. Grades are applied only when a school's configured percentage band matches the result.</div>

    {formOpen&&<div className="workspace-modal-backdrop" role="presentation" onMouseDown={(event)=>{if(event.target===event.currentTarget&&!saving)setFormOpen(false);}}><section className="workspace-modal assessment-create-modal" role="dialog" aria-modal="true" aria-labelledby="assessment-create-title"><div className="workspace-modal-heading"><div><span className="workspace-eyebrow">ACADEMIC RECORDS</span><h2 id="assessment-create-title">Create assessment</h2><p>Choose an assigned subject and the term it belongs to.</p></div><button onClick={()=>setFormOpen(false)} aria-label="Close"><X size={18}/></button></div><form onSubmit={createAssessment}><label>Academic year<Select required value={draft.academic_year_id} onChange={(event)=>setDraft({...draft,academic_year_id:event.target.value,term_id:"",class_id:"",subject_id:""})}>{years.map((item)=><option key={item.id} value={item.id}>{item.name}</option>)}</Select></label><div className="workspace-form-row"><label>Academic term<Select required value={draft.term_id} onChange={(event)=>{const term=activeTerms.find((item)=>item.id===event.target.value);setDraft({...draft,term_id:event.target.value,assessment_date:term?.starts_on??""});}}>{activeTerms.map((item)=><option key={item.id} value={item.id}>{item.name}</option>)}</Select></label><label>Class<Select required value={draft.class_id} onChange={(event)=>setDraft({...draft,class_id:event.target.value,subject_id:""})}>{activeClasses.map((item)=><option key={item.id} value={item.id}>{item.name}{item.stream?" · "+item.stream:""}</option>)}</Select></label></div><label>Assigned subject<Select required value={draft.subject_id} onChange={(event)=>setDraft({...draft,subject_id:event.target.value})}>{assignedSubjects.map((item)=><option key={item.subject_id} value={item.subject_id}>{item.subject_code} · {item.subject_name}</option>)}</Select></label><label>Assessment title<input required minLength={2} maxLength={120} value={draft.title} onChange={(event)=>setDraft({...draft,title:event.target.value})} placeholder="e.g. Term 1 English Test"/></label><div className="workspace-form-row"><label>Assessment type<Select value={draft.assessment_type} onChange={(event)=>setDraft({...draft,assessment_type:event.target.value})}>{assessmentTypes.map((item)=><option key={item.value} value={item.value}>{item.label}</option>)}</Select></label><label>Assessment date<input required type="date" min={activeTerms.find((item)=>item.id===draft.term_id)?.starts_on??undefined} max={activeTerms.find((item)=>item.id===draft.term_id)?.ends_on??undefined} value={draft.assessment_date} onChange={(event)=>setDraft({...draft,assessment_date:event.target.value})}/></label></div><label>Total marks<input required type="number" min="0.01" max="10000" step="0.01" value={draft.total_marks} onChange={(event)=>setDraft({...draft,total_marks:event.target.value})}/></label>{error&&<div className="workspace-form-error">{error}</div>}<div className="workspace-modal-actions"><button type="button" className="workspace-secondary" onClick={()=>setFormOpen(false)}>Cancel</button><button type="submit" className="workspace-primary" disabled={saving||!draft.term_id||!draft.class_id||!draft.subject_id}><Save size={14}/> Save draft assessment</button></div></form></section></div>}
  </>;
}
