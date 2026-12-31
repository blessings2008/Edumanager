import { useEffect, useMemo, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import type { FormEvent } from "react";
import { CalendarRange, CheckCircle2, Clock3, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import { supabase } from "./supabase";
import { Select } from "./SearchableSelect";

type AcademicYear = { id: string; name: string; status: string; starts_on?: string | null; ends_on?: string | null };
type SchoolClass = { id: string; name: string; stream: string | null; status: string; academic_year_id?: string };
type Schedule = {
  id: string;
  schedule_number: string;
  name: string;
  schedule_type: string;
  status: string;
  academic_year_id: string;
  effective_from: string | null;
  effective_to: string | null;
  created_at: string;
};
type ScheduleEntry = {
  id: string;
  entry_number: string;
  schedule_id: string;
  class_id: string;
  day_of_week: number;
  start_time: string;
  end_time: string;
  subject: string;
  teacher_name: string | null;
  teacher_membership_id: string | null;
  room: string | null;
};
type TeacherMember = { membership_id: string; full_name: string; email: string; member_role: string; member_status: string };
type TeacherAssignment = { assignment_id: string; academic_year_id: string; class_id: string; class_name: string; stream: string | null; membership_id: string; teacher_name: string; teacher_email: string; assignment_status: string };
const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const scheduleTypes: Record<string,string> = {
  class_timetable: "Class timetable",
  examination: "Examination schedule",
  activities: "School activities",
  other: "Other schedule",
};

function scheduleDatesOverlap(
  first: Pick<Schedule, "effective_from" | "effective_to">,
  second: Pick<Schedule, "effective_from" | "effective_to">,
) {
  return (!first.effective_to || !second.effective_from || first.effective_to >= second.effective_from)
    && (!second.effective_to || !first.effective_from || second.effective_to >= first.effective_from);
}
function lessonTimesOverlap(first: Pick<ScheduleEntry, "start_time" | "end_time">, second: Pick<ScheduleEntry, "start_time" | "end_time">) {
  return first.start_time.slice(0, 5) < second.end_time.slice(0, 5)
    && first.end_time.slice(0, 5) > second.start_time.slice(0, 5);
}
function sameResource(first: string | null | undefined, second: string | null | undefined) {
  return Boolean(first?.trim() && second?.trim() && first.trim().toLocaleLowerCase() === second.trim().toLocaleLowerCase());
}

export default function SchoolSchedules({ schoolId, years, classes, canManage }: {
  schoolId: string; years: AcademicYear[]; classes: SchoolClass[]; canManage: boolean;
}) {
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [entries, setEntries] = useState<ScheduleEntry[]>([]);
  const [teachers, setTeachers] = useState<TeacherMember[]>([]);
  const [teacherAssignments, setTeacherAssignments] = useState<TeacherAssignment[]>([]);
  const [assignmentError, setAssignmentError] = useState("");
  const [assignmentClassId, setAssignmentClassId] = useState(classes.find(item => item.status === "active" && years.some(year => year.id === item.academic_year_id && year.status === "active"))?.id ?? "");
  const [assignmentTeacherId, setAssignmentTeacherId] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showScheduleForm, setShowScheduleForm] = useState(false);
  const [showEntryForm, setShowEntryForm] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [scheduleDraft, setScheduleDraft] = useState({
    name: "", academic_year_id: years.find((year) => year.status === "active")?.id ?? years[0]?.id ?? "",
    schedule_type: "class_timetable", effective_from: "", effective_to: "",
  });
  const [entryDraft, setEntryDraft] = useState({
    class_id: classes.find((item) => item.status === "active")?.id ?? "",
    day_of_week: "1", start_time: "07:30", end_time: "08:20",
    subject: "", teacher_membership_id: "", room: "",
  });

  const selectedSchedule = schedules.find((schedule) => schedule.id === selectedId) ?? schedules[0] ?? null;
  const selectedEntries = useMemo(() => entries
    .filter((entry) => entry.schedule_id === selectedSchedule?.id)
    .sort((a,b) => a.day_of_week - b.day_of_week || a.start_time.localeCompare(b.start_time)),
  [entries, selectedSchedule?.id]);
  const entriesByDay = useMemo(() => weekdays.map((day, index) => ({ day, dayNumber: index + 1, entries: selectedEntries.filter(entry => entry.day_of_week === index + 1) })).filter(group => group.entries.length > 0), [selectedEntries]);
  const activeClasses = useMemo(() => classes.filter((item) => item.status === "active"
    && item.academic_year_id === selectedSchedule?.academic_year_id), [classes, selectedSchedule?.academic_year_id]);

  useEffect(() => {
    if (!activeClasses.some((item) => item.id === entryDraft.class_id)) {
      setEntryDraft((current) => ({ ...current, class_id: activeClasses[0]?.id ?? "" }));
    }
  }, [activeClasses, selectedSchedule?.id]);

  async function load() {
    if (!supabase) { setError("Schedule storage is not configured."); setLoading(false); return; }
    setLoading(true); setError("");
    const [scheduleResult, entryResult] = await Promise.all([
      supabase.from("school_schedules")
        .select("id,schedule_number,name,schedule_type,status,academic_year_id,effective_from,effective_to,created_at")
        .eq("school_id", schoolId).order("created_at", { ascending: false }),
      supabase.from("schedule_entries")
        .select("id,entry_number,schedule_id,class_id,day_of_week,start_time,end_time,subject,teacher_name,teacher_membership_id,room")
        .eq("school_id", schoolId).order("day_of_week").order("start_time"),
    ]);
    setLoading(false);
    if (scheduleResult.error) { setError(scheduleResult.error.message); return; }
    if (entryResult.error) { setError(entryResult.error.message); return; }
    const nextSchedules = (scheduleResult.data ?? []) as Schedule[];
    setSchedules(nextSchedules);
    setEntries((entryResult.data ?? []) as ScheduleEntry[]);
    if (canManage) {
      const [staffResult, assignmentResult] = await Promise.all([
        supabase.rpc("get_school_staff_directory", { p_school_id: schoolId }),
        supabase.rpc("get_school_class_teacher_assignments", { p_school_id: schoolId, p_academic_year_id: null }),
      ]);
      if (staffResult.error || assignmentResult.error) {
        setAssignmentError(staffResult.error?.message || assignmentResult.error?.message || "Teacher assignments could not be loaded.");
        setTeachers([]); setTeacherAssignments([]);
      } else {
        const staff = (staffResult.data ?? []) as TeacherMember[];
        setTeachers(staff.filter(item => item.member_role === "teacher" && item.member_status === "active"));
        setTeacherAssignments((assignmentResult.data ?? []) as TeacherAssignment[]);
        setAssignmentError("");
      }
    } else { setTeachers([]); setTeacherAssignments([]); setAssignmentError(""); }
    if (!nextSchedules.some((schedule) => schedule.id === selectedId)) setSelectedId(nextSchedules[0]?.id ?? "");
  }

  useEffect(() => { void load(); }, [schoolId]);

  async function createSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !canManage) return;
    if (!scheduleDraft.name.trim() || !scheduleDraft.academic_year_id) {
      setError("Enter a schedule name and select an academic year."); return;
    }
    if (scheduleDraft.effective_from && scheduleDraft.effective_to
      && scheduleDraft.effective_to < scheduleDraft.effective_from) {
      setError("The schedule end date cannot be earlier than its start date."); return;
    }
    const selectedYear = years.find((year) => year.id === scheduleDraft.academic_year_id);
    if ((scheduleDraft.effective_from && selectedYear?.starts_on && scheduleDraft.effective_from < selectedYear.starts_on)
      || (scheduleDraft.effective_to && selectedYear?.ends_on && scheduleDraft.effective_to > selectedYear.ends_on)) {
      setError("The schedule's effective dates must stay within the selected academic year."); return;
    }
    setBusy(true); setError(""); setNotice("");
    const { data, error: insertError } = await supabase.from("school_schedules").insert({
      school_id: schoolId,
      academic_year_id: scheduleDraft.academic_year_id,
      name: scheduleDraft.name.trim(),
      schedule_type: scheduleDraft.schedule_type,
      effective_from: scheduleDraft.effective_from || null,
      effective_to: scheduleDraft.effective_to || null,
    }).select("id,schedule_number").single();
    setBusy(false);
    if (insertError) { setError(insertError.message); return; }
    if (!data?.id || !data?.schedule_number) { setError("The schedule was saved, but its number was not returned."); return; }
    setNotice(`Schedule created: ${data.schedule_number}`);
    setShowScheduleForm(false);
    setScheduleDraft({ name: "", academic_year_id: scheduleDraft.academic_year_id, schedule_type: "class_timetable", effective_from: "", effective_to: "" });
    await load();
    setSelectedId(data.id);
  }

  async function createEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !canManage || !selectedSchedule) return;
    if (!activeClasses.some((item) => item.id === entryDraft.class_id) || !entryDraft.subject.trim()) {
      setError("Select a class belonging to the selected schedule's academic year and enter a subject."); return;
    }
    if (entryDraft.end_time <= entryDraft.start_time) { setError("The end time must be after the start time."); return; }
    if (selectedSchedule.status !== "draft") {
      setError("Only draft schedules can be changed. Create a new draft schedule to make timetable updates."); return;
    }
    const start = entryDraft.start_time;
    const end = entryDraft.end_time;
    const candidate = {
      class_id: entryDraft.class_id,
      day_of_week: Number(entryDraft.day_of_week),
      start_time: start,
      end_time: end,
      teacher_membership_id: entryDraft.teacher_membership_id || null,
      teacher_name: teachers.find(item => item.membership_id === entryDraft.teacher_membership_id)?.full_name ?? null,
      room: entryDraft.room.trim() || null,
    };
    const overlaps = entries.some((entry) => {
      if (entry.day_of_week !== candidate.day_of_week || !lessonTimesOverlap(candidate, entry)) return false;
      const otherSchedule = schedules.find((schedule) => schedule.id === entry.schedule_id);
      if (!otherSchedule || otherSchedule.status === "archived"
        || !scheduleDatesOverlap(selectedSchedule, otherSchedule)) return false;
      return entry.class_id === candidate.class_id
        || Boolean(candidate.teacher_membership_id && entry.teacher_membership_id === candidate.teacher_membership_id)
        || ((!candidate.teacher_membership_id || !entry.teacher_membership_id) && sameResource(entry.teacher_name, candidate.teacher_name))
        || sameResource(entry.room, candidate.room);
    });
    if (overlaps) {
      setError("That time conflicts with another timetable during the same effective dates for this class, teacher or room.");
      return;
    }

    setBusy(true); setError(""); setNotice("");
    const { data, error: insertError } = await supabase.from("schedule_entries").insert({
      school_id: schoolId,
      schedule_id: selectedSchedule.id,
      class_id: entryDraft.class_id,
      day_of_week: Number(entryDraft.day_of_week),
      start_time: start,
      end_time: end,
      subject: entryDraft.subject.trim(),
      teacher_membership_id: entryDraft.teacher_membership_id || null,
      teacher_name: teachers.find(item => item.membership_id === entryDraft.teacher_membership_id)?.full_name ?? null,
      room: entryDraft.room.trim() || null,
    }).select("id,entry_number,schedule_id,class_id,day_of_week,start_time,end_time,subject,teacher_name,teacher_membership_id,room").single();
    setBusy(false);
    if (insertError) { setError(insertError.message); return; }
    if (!data?.entry_number) { setError("The lesson was saved, but its reference number was not returned."); return; }
    setEntries((current) => [...current, data as ScheduleEntry]);
    setNotice(`Schedule entry created: ${data.entry_number}`);
    setShowEntryForm(false);
    setEntryDraft({ ...entryDraft, subject: "", teacher_membership_id: "", room: "" });
    await load();
  }

  async function publishSchedule() {
    if (!supabase || !canManage || !selectedSchedule) return;
    if (!selectedEntries.length) { setError("Add at least one schedule entry before publishing."); return; }
    const hasConflicts = selectedEntries.some((entry) => entries.some((other) => {
      if (other.id === entry.id || other.day_of_week !== entry.day_of_week || !lessonTimesOverlap(entry, other)) return false;
      const otherSchedule = schedules.find((schedule) => schedule.id === other.schedule_id);
      if (!otherSchedule || otherSchedule.status === "archived"
        || !scheduleDatesOverlap(selectedSchedule, otherSchedule)) return false;
      return entry.class_id === other.class_id
        || Boolean(entry.teacher_membership_id && other.teacher_membership_id === entry.teacher_membership_id)
        || ((!entry.teacher_membership_id || !other.teacher_membership_id) && sameResource(entry.teacher_name, other.teacher_name))
        || sameResource(entry.room, other.room);
    }));
    if (hasConflicts) {
      setError("This timetable has a class, teacher or room conflict with another schedule covering the same dates. Resolve the conflict before publishing.");
      return;
    }
    setBusy(true); setError(""); setNotice("");
    const { error: updateError } = await supabase.from("school_schedules")
      .update({ status: "published" }).eq("id", selectedSchedule.id).eq("school_id", schoolId);
    setBusy(false);
    if (updateError) { setError(updateError.message); return; }
    setNotice(`${selectedSchedule.schedule_number} is now published.`);
    await load();
  }


  async function assignTeacher(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supabase || !canManage || !assignmentClassId || !assignmentTeacherId) return;
    const selectedClass = classes.find(item => item.id === assignmentClassId);
    if (!selectedClass?.academic_year_id) { setAssignmentError("Select a class with an academic year."); return; }
    setBusy(true); setAssignmentError("");
    const { error: saveError } = await supabase.rpc("set_school_class_teacher", {
      p_school_id: schoolId, p_academic_year_id: selectedClass.academic_year_id,
      p_class_id: assignmentClassId, p_membership_id: assignmentTeacherId, p_assigned: true,
    });
    setBusy(false);
    if (saveError) { setAssignmentError(saveError.message); return; }
    setAssignmentTeacherId("");
    await load();
  }

  async function unassignTeacher(item: TeacherAssignment) {
    if (!supabase || !canManage) return;
    setBusy(true); setAssignmentError("");
    const { error: saveError } = await supabase.rpc("set_school_class_teacher", {
      p_school_id: schoolId, p_academic_year_id: item.academic_year_id,
      p_class_id: item.class_id, p_membership_id: item.membership_id, p_assigned: false,
    });
    setBusy(false);
    if (saveError) { setAssignmentError(saveError.message); return; }
    await load();
  }

  function className(classId: string) {
    const item = classes.find((candidate) => candidate.id === classId);
    return item ? [item.name, item.stream].filter(Boolean).join(" · ") : "Class unavailable";
  }

  return <div className="school-schedules">
    <div className="schedule-summary">
      <div><span className="workspace-eyebrow">ACADEMIC PLANNING</span><h2>School schedules</h2><p>Every timetable receives its own permanent schedule number. Individual lesson slots receive separate references.</p></div>
      {canManage && <button className="workspace-primary" onClick={() => { setError(""); setShowScheduleForm((value) => !value); }}><Plus size={16}/>{showScheduleForm ? "Close form" : "Create schedule"}</button>}
    </div>

    {notice && <div className="workspace-notice" role="status"><CheckCircle2 size={16}/>{notice}</div>}
    {error && <div className="workspace-form-error" role="alert">{error}</div>}

    {canManage && <section className="workspace-card schedule-create-card">
      <div className="schedule-card-heading"><div><h3>Class teacher assignments</h3><p>Assigned teachers can only view the students and attendance for their classes.</p></div><span>{teacherAssignments.filter(item => item.assignment_status === "active").length} active</span></div>
      {assignmentError && <div className="workspace-form-error" role="alert">{assignmentError}</div>}
      <form className="schedule-form-grid" onSubmit={assignTeacher}>
        <label>Class<Select value={assignmentClassId} onChange={event => setAssignmentClassId(event.target.value)} required>
          <option value="">Select class</option>{classes.filter(item => item.status === "active" && years.some(year => year.id === item.academic_year_id && year.status === "active")).map(item => <option key={item.id} value={item.id}>{className(item.id)}</option>)}
        </Select></label>
        <label>Teacher<Select value={assignmentTeacherId} onChange={event => setAssignmentTeacherId(event.target.value)} required>
          <option value="">Select teacher</option>{teachers.map(item => <option key={item.membership_id} value={item.membership_id}>{item.full_name} · {item.email}</option>)}
        </Select></label>
        <button className="workspace-primary" type="submit" disabled={busy || !assignmentClassId || !assignmentTeacherId}>{busy ? "Saving…" : "Assign teacher"}</button>
      </form>
      {teacherAssignments.some(item => item.assignment_status === "active") && <div className="workspace-record-list">{teacherAssignments.filter(item => item.assignment_status === "active").map(item => <article key={item.assignment_id}>
        <div><strong>{item.teacher_name}</strong><small>{item.class_name}{item.stream ? " · " + item.stream : ""} · {years.find(year => year.id === item.academic_year_id)?.name ?? "Academic year"}</small></div>
        <button className="workspace-secondary" type="button" disabled={busy} onClick={() => void unassignTeacher(item)}>Unassign</button>
      </article>)}</div>}
    </section>}


    {showScheduleForm && <section className="workspace-card schedule-create-card">
      <h3>Create a schedule</h3>
      <form className="schedule-form-grid" onSubmit={createSchedule}>
        <label>Schedule name<input value={scheduleDraft.name} onChange={(event) => setScheduleDraft({ ...scheduleDraft, name: event.target.value })} placeholder="e.g. 2027 Term 1 Class Timetable" maxLength={120} required /></label>
        <label>Academic year<Select value={scheduleDraft.academic_year_id} onChange={(event) => setScheduleDraft({ ...scheduleDraft, academic_year_id: event.target.value })} required>{years.map((year) => <option key={year.id} value={year.id}>{year.name}</option>)}</Select></label>
        <label>Schedule type<Select value={scheduleDraft.schedule_type} onChange={(event) => setScheduleDraft({ ...scheduleDraft, schedule_type: event.target.value })}>{Object.entries(scheduleTypes).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</Select></label>
        <label>Effective from<input type="date" value={scheduleDraft.effective_from} onChange={(event) => setScheduleDraft({ ...scheduleDraft, effective_from: event.target.value })}/></label>
        <label>Effective to<input type="date" value={scheduleDraft.effective_to} onChange={(event) => setScheduleDraft({ ...scheduleDraft, effective_to: event.target.value })}/></label>
        <button className="workspace-primary" type="submit" disabled={busy}>{busy ? "Creating…" : "Create schedule and assign number"}</button>
      </form>
    </section>}

    {loading ? <WorkspaceContentSkeleton /> :
      schedules.length === 0 ? <div className="workspace-empty"><span><CalendarRange size={22}/></span><strong>No schedules yet</strong><p>Create your first timetable or school activity schedule. EduManager will generate its permanent reference automatically.</p>{canManage && <button onClick={() => setShowScheduleForm(true)}><Plus size={15}/>Create first schedule</button>}</div> :
      <div className="schedule-layout">
        <section className="workspace-card schedule-list-card">
          <div className="schedule-card-heading"><h3>Schedules</h3><button className="workspace-icon-button" onClick={() => void load()} aria-label="Refresh schedules"><RefreshCw size={15}/></button></div>
          {schedules.map((schedule) => <button key={schedule.id} className={`schedule-list-item ${selectedSchedule?.id === schedule.id ? "selected" : ""}`} onClick={() => setSelectedId(schedule.id)}>
            <span><strong>{schedule.name}</strong><small>{schedule.schedule_number} · {scheduleTypes[schedule.schedule_type] ?? schedule.schedule_type}</small></span>
            <span className={`schedule-status ${schedule.status}`}>{schedule.status}</span>
          </button>)}
        </section>
        {selectedSchedule && <section className="workspace-card schedule-detail-card">
          <div className="schedule-detail-heading"><div><span className="workspace-eyebrow">PERMANENT SCHEDULE NUMBER</span><h3>{selectedSchedule.name}</h3><p>{scheduleTypes[selectedSchedule.schedule_type] ?? selectedSchedule.schedule_type} · {years.find((year) => year.id === selectedSchedule.academic_year_id)?.name ?? "Academic year"}</p></div><span className="schedule-number">{selectedSchedule.schedule_number}</span></div>
          <div className="schedule-meta"><span>Status: <strong>{selectedSchedule.status}</strong></span><span>Effective: <strong>{selectedSchedule.effective_from || "Not set"} – {selectedSchedule.effective_to || "Not set"}</strong></span><span><strong>{selectedEntries.length}</strong> entries</span></div>
          <div className="schedule-entries-heading"><div><h4>Schedule entries</h4><p>Each lesson has its own reference number.</p></div>{canManage && selectedSchedule.status === "draft" && <button className="workspace-primary compact" onClick={() => { setError(""); setShowEntryForm((value) => !value); }}><Plus size={15}/>{showEntryForm ? "Close" : "Add lesson"}</button>}</div>
          {showEntryForm && <form className="schedule-entry-form" onSubmit={createEntry}>
            <label>Class<Select value={entryDraft.class_id} onChange={(event) => setEntryDraft({ ...entryDraft, class_id: event.target.value })} required>{activeClasses.map((item) => <option key={item.id} value={item.id}>{className(item.id)}</option>)}</Select></label>
            <label>Day<Select value={entryDraft.day_of_week} onChange={(event) => setEntryDraft({ ...entryDraft, day_of_week: event.target.value })}>{weekdays.map((day,index) => <option key={day} value={index+1}>{day}</option>)}</Select></label>
            <label>Subject<input value={entryDraft.subject} onChange={(event) => setEntryDraft({ ...entryDraft, subject: event.target.value })} maxLength={100} required placeholder="e.g. Mathematics"/></label>
            <label>Teacher (optional)<Select value={entryDraft.teacher_membership_id} onChange={event => setEntryDraft({ ...entryDraft, teacher_membership_id: event.target.value })}>
              <option value="">No teacher assigned</option>{teachers.map(item => <option key={item.membership_id} value={item.membership_id}>{item.full_name}</option>)}
            </Select></label>
            <label>Start time<input type="time" value={entryDraft.start_time} onChange={(event) => setEntryDraft({ ...entryDraft, start_time: event.target.value })} required/></label>
            <label>End time<input type="time" value={entryDraft.end_time} onChange={(event) => setEntryDraft({ ...entryDraft, end_time: event.target.value })} required/></label>
            <label>Room (optional)<input value={entryDraft.room} onChange={(event) => setEntryDraft({ ...entryDraft, room: event.target.value })} maxLength={80} placeholder="e.g. Room 04"/></label>
            <div className="schedule-entry-actions"><button className="workspace-secondary" type="button" onClick={() => setShowEntryForm(false)}>Cancel</button><button className="workspace-primary" type="submit" disabled={busy}>{busy ? "Saving…" : "Save lesson and assign ID"}</button></div>
          </form>}
          {selectedEntries.length === 0 ? <div className="schedule-empty-entries"><Clock3 size={19}/><span>No lessons have been added to this schedule yet.</span></div> :
            <div className="schedule-entry-list">{entriesByDay.map(group => <section className="schedule-entry-day" key={group.dayNumber} aria-label={`${group.day} lessons`}><h5>{group.day}<span>{group.entries.length} {group.entries.length === 1 ? "lesson" : "lessons"}</span></h5>{group.entries.map((entry) => <article className="schedule-entry-row" key={entry.id}>
              <div className="schedule-entry-time"><strong>{entry.start_time.slice(0,5)}</strong><small>to {entry.end_time.slice(0,5)}</small></div>
              <div className="schedule-entry-main"><strong>{entry.subject}</strong><small>{className(entry.class_id)}{entry.teacher_name ? ` · ${entry.teacher_name}` : ""}{entry.room ? ` · ${entry.room}` : ""}</small><code>{entry.entry_number}</code></div>
            </article>)}</section>)}</div>}
          {canManage && selectedSchedule.status === "draft" && <div className="schedule-publish-row"><button className="workspace-primary" onClick={() => void publishSchedule()} disabled={busy}><ShieldCheck size={15}/>Publish schedule</button><small>Publishing makes this timetable the active reference for staff and classes.</small></div>}
        </section>}
      </div>}
  </div>;
}
