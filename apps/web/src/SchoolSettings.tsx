import { useCallback, useEffect, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import type { FormEvent } from "react";
import { Building2, LoaderCircle, RefreshCw, Save, ShieldCheck } from "lucide-react";
import { supabase } from "./supabase";
import "./school-settings.css";
import { Select } from "./SearchableSelect";

type SchoolSettingsRecord = {
  school_id: string;
  school_number: string;
  school_name: string;
  school_slug: string;
  school_type: string;
  education_levels: string[];
  registration_number: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  district: string | null;
  physical_address: string | null;
  country_code: string;
  timezone: string;
  currency_code: string;
  school_status: string;
  updated_at: string;
};
type SchoolFeatureKey = "students" | "academics" | "attendance" | "finance" | "communications" | "staff";
type SchoolFeatureSetting = { feature_key: SchoolFeatureKey; enabled: boolean; updated_at: string | null };
type SchoolSettingsDraft = {
  school_name: string;
  school_type: string;
  education_levels: string[];
  registration_number: string;
  phone: string;
  email: string;
  website: string;
  district: string;
  physical_address: string;
};
const schoolTypes = [
  { value: "government", label: "Government" },
  { value: "private", label: "Private" },
  { value: "faith_based", label: "Faith-based" },
  { value: "community", label: "Community" },
  { value: "international", label: "International" },
  { value: "other", label: "Other" },
];
const educationOptions = [
  { value: "early_childhood", label: "Early childhood / pre-school" },
  { value: "primary", label: "Primary" },
  { value: "secondary", label: "Secondary" },
  { value: "college", label: "College" },
  { value: "technical_vocational", label: "Technical / vocational" },
  { value: "other", label: "Other" },
];
const featureLabels: Record<SchoolFeatureKey, { title: string; description: string }> = {
  students: { title: "Student management", description: "Student register, profiles and enrolment records." },
  academics: { title: "Academics and assessments", description: "Academic years, classes, subjects, assessments and reports." },
  attendance: { title: "Attendance", description: "Student attendance registers and parent absence alerts." },
  finance: { title: "Finance", description: "Fee accounts, collections, accounting and finance records." },
  communications: { title: "School notices", description: "School announcements and parent-portal notices." },
  staff: { title: "Staff and payroll", description: "Staff directory, leave and payroll workflows." },
};
const emptyDraft: SchoolSettingsDraft = {
  school_name: "", school_type: "other", education_levels: ["primary"],
  registration_number: "", phone: "", email: "", website: "", district: "", physical_address: "",
};

export default function SchoolSettings({ schoolId, onNotify }: {
  schoolId: string; onNotify: (message: string) => void;
}) {
  const [record, setRecord] = useState<SchoolSettingsRecord | null>(null);
  const [draft, setDraft] = useState<SchoolSettingsDraft>(emptyDraft);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [features, setFeatures] = useState<SchoolFeatureSetting[]>([]);
  const [featuresLoading, setFeaturesLoading] = useState(true);
  const [featuresError, setFeaturesError] = useState("");
  const [featureSaving, setFeatureSaving] = useState<SchoolFeatureKey | null>(null);

  const loadFeatures = useCallback(async () => {
    if (!supabase) { setFeaturesError("Secure feature settings are unavailable."); setFeaturesLoading(false); return; }
    setFeaturesLoading(true);
    setFeaturesError("");
    const { data, error: loadError } = await supabase.rpc("get_school_feature_settings", { p_school_id: schoolId });
    if (loadError || !Array.isArray(data)) {
      setFeatures([]);
      setFeaturesError(loadError?.message || "School feature settings could not be loaded.");
    } else {
      const valid = data.filter((row): row is SchoolFeatureSetting => typeof row === "object" && row !== null
        && ["students","academics","attendance","finance","communications","staff"].includes(String((row as SchoolFeatureSetting).feature_key))
        && typeof (row as SchoolFeatureSetting).enabled === "boolean") as SchoolFeatureSetting[];
      setFeatures(valid);
      if (valid.length !== 6) setFeaturesError("The feature settings response was incomplete. Refresh before changing a feature.");
    }
    setFeaturesLoading(false);
  }, [schoolId]);

  const updateFeature = async (featureKey: SchoolFeatureKey, enabled: boolean) => {
    if (!supabase || featureSaving) return;
    if (!enabled && !window.confirm(`Disable ${featureLabels[featureKey].title}? Staff will lose access to this module until the school owner enables it again.`)) return;
    setFeatureSaving(featureKey);
    setFeaturesError("");
    const { error: updateError } = await supabase.rpc("update_school_feature_setting", {
      p_school_id: schoolId, p_feature_key: featureKey, p_enabled: enabled,
    });
    if (updateError) setFeaturesError(updateError.message || "The feature setting could not be updated.");
    else {
      setFeatures(current => current.map(item => item.feature_key === featureKey ? { ...item, enabled, updated_at: new Date().toISOString() } : item));
      onNotify(`${featureLabels[featureKey].title} ${enabled ? "enabled" : "disabled"}.`);
    }
    setFeatureSaving(null);
  };

  const loadSettings = useCallback(async () => {
    if (!supabase) { setError("Secure school settings are unavailable."); setLoading(false); return; }
    setLoading(true);
    setError("");
    try {
      const { data, error: loadError } = await supabase.rpc("get_school_settings", { p_school_id: schoolId });
      if (loadError) throw new Error(loadError.message || "School settings could not be loaded.");
      const row = Array.isArray(data) ? data[0] as SchoolSettingsRecord | undefined : undefined;
      if (!row || typeof row.school_id !== "string") throw new Error("EduManager could not verify the school settings record.");
      setRecord(row);
      setDraft({
        school_name: row.school_name ?? "",
        school_type: row.school_type ?? "other",
        education_levels: Array.isArray(row.education_levels) ? row.education_levels : [],
        registration_number: row.registration_number ?? "",
        phone: row.phone ?? "",
        email: row.email ?? "",
        website: row.website ?? "",
        district: row.district ?? "",
        physical_address: row.physical_address ?? "",
      });
    } catch (cause) {
      setRecord(null);
      setError(cause instanceof Error ? cause.message : "School settings could not be loaded. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }, [schoolId]);

  useEffect(() => { void loadSettings(); void loadFeatures(); }, [loadSettings, loadFeatures]);

  const toggleLevel = (level: string, checked: boolean) => {
    setDraft((current) => ({
      ...current,
      education_levels: checked
        ? [...new Set([...current.education_levels, level])]
        : current.education_levels.filter((item) => item !== level),
    }));
  };

  const saveSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!supabase || !record) return;
    if (draft.education_levels.length === 0) {
      setError("Select at least one education level.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const { error: saveError } = await supabase.rpc("update_school_settings", {
        p_school_id: schoolId,
        p_school_name: draft.school_name.trim(),
        p_school_type: draft.school_type,
        p_education_levels: draft.education_levels,
        p_registration_number: draft.registration_number.trim() || null,
        p_phone: draft.phone.trim() || null,
        p_email: draft.email.trim() || null,
        p_website: draft.website.trim() || null,
        p_district: draft.district.trim() || null,
        p_physical_address: draft.physical_address.trim() || null,
      });
      if (saveError) throw new Error(saveError.message || "School settings could not be saved.");
      onNotify("School profile settings updated.");
      await loadSettings();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "School settings could not be saved. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <WorkspaceContentSkeleton />;
  if (!record) return <section className="school-settings-card"><div className="school-settings-error"><strong>School settings unavailable</strong><p>{error}</p><button className="workspace-secondary" onClick={() => void loadSettings()}><RefreshCw size={14}/> Try again</button></div></section>;

  return <div className="school-settings-layout">
    <section className="school-settings-card">
      <div className="school-settings-heading"><span className="school-settings-icon"><Building2 size={19}/></span><div><h2>School profile</h2><p>Maintain the official details used across your EduManager workspace.</p></div></div>
      <div className="school-settings-identifiers">
        <div><span>School ID</span><strong>{record.school_number}</strong></div>
        <div><span>Workspace address</span><strong>{record.school_slug}</strong></div>
        <div><span>Configured currency</span><strong>{record.currency_code}</strong></div>
        <div><span>Time zone</span><strong>{record.timezone}</strong></div>
      </div>
      <form className="school-settings-form" onSubmit={saveSettings}>
        <div className="school-settings-section"><strong>Identity and classification</strong><span>Changes here are recorded in the school audit history.</span></div>
        <label>Official school name<input required minLength={2} maxLength={160} value={draft.school_name} onChange={(event)=>setDraft({...draft,school_name:event.target.value})}/></label>
        <div className="workspace-form-row">
          <label>School type<Select value={draft.school_type} onChange={(event)=>setDraft({...draft,school_type:event.target.value})}>{schoolTypes.map((item)=><option key={item.value} value={item.value}>{item.label}</option>)}</Select></label>
          <label>Registration number<input maxLength={80} value={draft.registration_number} onChange={(event)=>setDraft({...draft,registration_number:event.target.value})} placeholder="Optional"/></label>
        </div>
        <fieldset className="school-settings-levels"><legend>Education levels offered</legend><div>{educationOptions.map((item)=><label key={item.value}><input type="checkbox" checked={draft.education_levels.includes(item.value)} onChange={(event)=>toggleLevel(item.value,event.target.checked)}/>{item.label}</label>)}</div></fieldset>
        <div className="school-settings-section"><strong>Contact and location</strong><span>These details help families and partners identify the school.</span></div>
        <div className="workspace-form-row">
          <label>School phone<input type="tel" maxLength={30} value={draft.phone} onChange={(event)=>setDraft({...draft,phone:event.target.value})} placeholder="+265…"/></label>
          <label>School email<input type="email" maxLength={160} value={draft.email} onChange={(event)=>setDraft({...draft,email:event.target.value})} placeholder="office@school.mw"/></label>
        </div>
        <div className="workspace-form-row">
          <label>Website<input type="url" maxLength={200} value={draft.website} onChange={(event)=>setDraft({...draft,website:event.target.value})} placeholder="https://school.mw"/></label>
          <label>District<input maxLength={80} value={draft.district} onChange={(event)=>setDraft({...draft,district:event.target.value})} placeholder="e.g. Ntcheu"/></label>
        </div>
        <label>Physical address / area<input maxLength={240} value={draft.physical_address} onChange={(event)=>setDraft({...draft,physical_address:event.target.value})} placeholder="Village, trading centre, town or street"/></label>
        {error&&<div className="school-settings-error" role="alert">{error}</div>}
        <div className="school-settings-footer"><span><ShieldCheck size={15}/> Only the school owner can change these settings.</span><button className="workspace-primary" type="submit" disabled={saving||draft.education_levels.length===0}>{saving?<LoaderCircle className="school-settings-spin" size={15}/>:<Save size={15}/>} Save school settings</button></div>
      </form>
    </section>
    <aside className="school-settings-side">
      <section className="school-settings-card school-feature-settings"><div className="school-settings-section"><strong>School feature controls</strong><span>Only the school owner can change these switches. Disabled features are blocked by the backend as well as hidden from navigation.</span></div>
        {featuresLoading ? <WorkspaceContentSkeleton /> : featuresError ? <div className="school-settings-error" role="alert"><p>{featuresError}</p><button className="workspace-secondary" type="button" onClick={() => void loadFeatures()}><RefreshCw size={14}/> Retry</button></div> : <div className="school-feature-list">{features.map(feature => <label className="school-feature-row" key={feature.feature_key}><span><strong>{featureLabels[feature.feature_key].title}</strong><small>{featureLabels[feature.feature_key].description}</small></span><input type="checkbox" checked={feature.enabled} disabled={featureSaving !== null} onChange={event => void updateFeature(feature.feature_key,event.target.checked)} aria-label={`${feature.enabled ? "Disable" : "Enable"} ${featureLabels[feature.feature_key].title}`}/></label>)}</div>}
      </section>
      <section className="school-settings-card"><div className="school-settings-section"><strong>Protected configuration</strong></div><p>School number, workspace address, country, time zone and currency are protected from editing here. Currency changes require a separate finance review so existing fee schedules and invoices are not affected.</p><div className="school-settings-readonly"><span>Country</span><strong>{record.country_code}</strong><span>School status</span><strong>{record.school_status}</strong></div></section>
      <section className="school-settings-card"><div className="school-settings-section"><strong>Change history</strong></div><p>Every successful profile update is recorded in the school audit history. The last recorded update was {new Date(record.updated_at).toLocaleString()}.</p></section>
    </aside>
  </div>;
}
