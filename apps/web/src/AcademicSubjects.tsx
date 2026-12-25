import { useCallback, useEffect, useMemo, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import type { FormEvent } from "react";
import { BookOpen, Plus, Pencil, RefreshCw, LoaderCircle, Link2, X, Trash2, Save } from "lucide-react";
import { supabase } from "./supabase";
import "./academic-subjects.css";
import { Select } from "./SearchableSelect";

type AcademicYear = { id: string; name: string; status: string };
type SchoolClass = { id: string; name: string; stream: string | null; status: string; academic_year_id?: string };
type Subject = {
  subject_id: string; code: string; name: string; description: string | null;
  subject_status: "active" | "archived"; assignment_count: number; created_at: string; updated_at: string;
};
type ClassSubject = {
  assignment_id: string; academic_year_id: string; academic_year_name: string;
  class_id: string; class_name: string; stream: string | null;
  subject_id: string; subject_code: string; subject_name: string; created_at: string;
};
type SubjectDraft = { code: string; name: string; description: string; status: "active" | "archived" };
const emptyDraft: SubjectDraft = { code: "", name: "", description: "", status: "active" };

export default function AcademicSubjects({ schoolId, years, classes, canWrite, onNotify }: {
  schoolId: string; years: AcademicYear[]; classes: SchoolClass[]; canWrite: boolean; onNotify: (message: string) => void;
}) {
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [assignments, setAssignments] = useState<ClassSubject[]>([]);
  const [selectedYearId, setSelectedYearId] = useState(years.find((year) => year.status === "active")?.id ?? years[0]?.id ?? "");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<SubjectDraft>(emptyDraft);
  const [selectedClassId, setSelectedClassId] = useState("");
  const [selectedSubjectId, setSelectedSubjectId] = useState("");

  useEffect(() => {
    setSelectedYearId(years.find((year) => year.status === "active")?.id ?? years[0]?.id ?? "");
  }, [schoolId, years]);

  const activeClasses = useMemo(() => classes.filter((item) => item.status === "active" && item.academic_year_id === selectedYearId), [classes, selectedYearId]);
  const activeSubjects = useMemo(() => subjects.filter((item) => item.subject_status === "active"), [subjects]);

  const load = useCallback(async () => {
    if (!supabase) { setError("Secure academic records are unavailable."); setLoading(false); return; }
    setLoading(true);
    setError("");
    const [subjectResult, assignmentResult] = await Promise.all([
      supabase.rpc("get_school_subjects", { p_school_id: schoolId }),
      supabase.rpc("get_school_class_subjects", { p_school_id: schoolId, p_academic_year_id: selectedYearId || null }),
    ]);
    if (subjectResult.error || assignmentResult.error) {
      setError(subjectResult.error?.message || assignmentResult.error?.message || "Academic subjects could not be loaded.");
      setSubjects([]);
      setAssignments([]);
    } else {
      setSubjects((subjectResult.data ?? []) as Subject[]);
      setAssignments((assignmentResult.data ?? []) as ClassSubject[]);
    }
    setLoading(false);
  }, [schoolId, selectedYearId]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!activeClasses.some((item) => item.id === selectedClassId)) setSelectedClassId(activeClasses[0]?.id ?? "");
  }, [activeClasses, selectedClassId]);
  useEffect(() => {
    if (!activeSubjects.some((item) => item.subject_id === selectedSubjectId)) setSelectedSubjectId(activeSubjects[0]?.subject_id ?? "");
  }, [activeSubjects, selectedSubjectId]);

  const openForm = (subject?: Subject) => {
    setEditingId(subject?.subject_id ?? null);
    setDraft(subject ? {
      code: subject.code, name: subject.name, description: subject.description ?? "", status: subject.subject_status,
    } : emptyDraft);
    setError("");
    setFormOpen(true);
  };

  const saveSubject = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || !canWrite) return;
    setSaving(true);
    setError("");
    const { error: saveError } = await supabase.rpc("save_school_subject", {
      p_school_id: schoolId, p_subject_id: editingId, p_code: draft.code.trim().toUpperCase(),
      p_name: draft.name.trim(), p_description: draft.description.trim() || null, p_status: draft.status,
    });
    setSaving(false);
    if (saveError) { setError(saveError.message || "Subject could not be saved."); return; }
    setFormOpen(false);
    setEditingId(null);
    setDraft(emptyDraft);
    onNotify(editingId ? "Subject updated." : "Subject created.");
    await load();
  };

  const assignSubject = async (assigned: boolean, subjectId: string, classId: string) => {
    if (!supabase || !canWrite || !selectedYearId) return;
    setSaving(true);
    setError("");
    const { error: assignError } = await supabase.rpc("set_school_class_subject", {
      p_school_id: schoolId, p_academic_year_id: selectedYearId,
      p_class_id: classId, p_subject_id: subjectId, p_assigned: assigned,
    });
    setSaving(false);
    if (assignError) { setError(assignError.message || "Class subject assignment could not be updated."); return; }
    onNotify(assigned ? "Subject assigned to class." : "Subject removed from class.");
    await load();
  };

  const assignedKeys = new Set(assignments.map((item) => item.class_id + ":" + item.subject_id));
  const selectedClass = activeClasses.find((item) => item.id === selectedClassId);
  const classAssignments = assignments.filter((item) => item.class_id === selectedClassId);

  return <>
    <div className="academic-subjects-summary"><div><span className="academic-subjects-icon"><BookOpen size={18}/></span><div><strong>Subject catalogue</strong><p>{subjects.length} subjects · {assignments.length} class assignments for the selected year</p></div></div>{canWrite&&<button className="workspace-primary" onClick={()=>openForm()}><Plus size={15}/> Add subject</button>}</div>
    {error&&<div className="workspace-error"><strong>Academic records need attention</strong><p>{error}</p></div>}
    <div className="academic-subjects-grid">
      <section className="workspace-card">
        <div className="workspace-card-heading"><div><h2>School subjects</h2><p>Maintain a reusable subject catalogue for the school.</p></div><button className="icon-button" onClick={()=>void load()} aria-label="Refresh subjects"><RefreshCw size={15}/></button></div>
        {loading?<WorkspaceContentSkeleton />:subjects.length?<div className="academic-subject-list">{subjects.map((subject)=><article key={subject.subject_id}><div className="academic-subject-code">{subject.code}</div><div className="academic-subject-details"><strong>{subject.name}</strong><p>{subject.description||"No description added."}</p><small>{subject.assignment_count} class assignments · <span className={subject.subject_status==="active"?"is-active":"is-archived"}>{subject.subject_status}</span></small></div>{canWrite&&<button className="icon-button" aria-label={"Edit "+subject.name} onClick={()=>openForm(subject)}><Pencil size={15}/></button>}</article>)}</div>:<div className="academic-subjects-empty"><BookOpen size={20}/><strong>No subjects yet</strong><span>Add the subjects your school teaches.</span></div>}
      </section>
      <section className="workspace-card">
        <div className="workspace-card-heading"><div><h2>Class subject assignments</h2><p>Choose the subjects taught in each class.</p></div></div>
        <label className="academic-subjects-select">Academic year<Select value={selectedYearId} onChange={(event)=>setSelectedYearId(event.target.value)}><option value="">Select academic year</option>{years.map((year)=><option key={year.id} value={year.id}>{year.name}</option>)}</Select></label>
        {canWrite&&<div className="academic-assignment-form"><label>Class<Select value={selectedClassId} onChange={(event)=>setSelectedClassId(event.target.value)}><option value="">Select class</option>{activeClasses.map((item)=><option key={item.id} value={item.id}>{item.name}{item.stream?" · "+item.stream:""}</option>)}</Select></label><label>Subject<Select value={selectedSubjectId} onChange={(event)=>setSelectedSubjectId(event.target.value)}><option value="">Select subject</option>{activeSubjects.map((item)=><option key={item.subject_id} value={item.subject_id}>{item.code} · {item.name}</option>)}</Select></label><button className="workspace-primary" disabled={saving||!selectedYearId||!selectedClassId||!selectedSubjectId||assignedKeys.has(selectedClassId+":"+selectedSubjectId)} onClick={()=>void assignSubject(true,selectedSubjectId,selectedClassId)}><Link2 size={14}/> Assign subject</button></div>}
        <div className="academic-class-subjects"><div className="academic-class-subjects-heading"><strong>{selectedClass?[selectedClass.name,selectedClass.stream].filter(Boolean).join(" · "):"Class assignments"}</strong><span>{classAssignments.length} subjects</span></div>{classAssignments.length?classAssignments.map((item)=><div className="academic-class-subject-row" key={item.assignment_id}><span><strong>{item.subject_code}</strong>{item.subject_name}</span>{canWrite&&<button className="icon-button" aria-label={"Remove "+item.subject_name+" from class"} disabled={saving} onClick={()=>void assignSubject(false,item.subject_id,item.class_id)}><Trash2 size={14}/></button>}</div>):<div className="academic-subjects-empty">No subjects assigned to this class for the selected year.</div>}</div>
      </section>
    </div>
    {formOpen&&<div className="workspace-modal-backdrop" role="presentation" onMouseDown={(event)=>{if(event.target===event.currentTarget&&!saving)setFormOpen(false);}}><section className="workspace-modal academic-subject-modal" role="dialog" aria-modal="true" aria-labelledby="subject-modal-title"><div className="workspace-modal-heading"><div><span className="workspace-eyebrow">ACADEMIC SETUP</span><h2 id="subject-modal-title">{editingId?"Edit subject":"Add school subject"}</h2></div><button onClick={()=>setFormOpen(false)} aria-label="Close" disabled={saving}><X size={18}/></button></div><form onSubmit={saveSubject}><label>Subject code<input required minLength={2} maxLength={20} value={draft.code} onChange={(event)=>setDraft({...draft,code:event.target.value.toUpperCase()})} placeholder="e.g. ENG"/></label><label>Subject name<input required minLength={2} maxLength={100} value={draft.name} onChange={(event)=>setDraft({...draft,name:event.target.value})} placeholder="e.g. English Language"/></label><label>Description<textarea maxLength={500} rows={3} value={draft.description} onChange={(event)=>setDraft({...draft,description:event.target.value})} placeholder="Optional subject description"/></label><label>Status<Select value={draft.status} onChange={(event)=>setDraft({...draft,status:event.target.value as SubjectDraft["status"]})}><option value="active">Active</option><option value="archived">Archived</option></Select></label>{error&&<div className="workspace-form-error">{error}</div>}<div className="workspace-modal-actions"><button type="button" className="workspace-secondary" onClick={()=>setFormOpen(false)} disabled={saving}>Cancel</button><button type="submit" className="workspace-primary" disabled={saving}>{saving?<LoaderCircle className="academic-subjects-spin" size={15}/>:<Save size={15}/>} Save subject</button></div></form></section></div>}
  </>;
}
