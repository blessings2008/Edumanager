import { useCallback, useEffect, useState } from "react";
import { WorkspaceContentSkeleton } from "./Skeleton";
import { AlertTriangle, Download, FileText, LoaderCircle, Trash2, Upload, X } from "lucide-react";
import { supabase } from "./supabase";
import "./staff-documents.css";
import { Select } from "./SearchableSelect";

type StaffDocument = {
  document_id: string;
  document_name: string;
  document_type: string;
  content_type: string;
  file_size: number;
  uploaded_by_name: string;
  created_at: string;
  storage_path: string;
};

const documentTypes = [
  { value: "contract", label: "Employment contract" },
  { value: "appointment_letter", label: "Appointment letter" },
  { value: "qualification", label: "Qualification / certificate" },
  { value: "identification", label: "Identification record" },
  { value: "other", label: "Other" },
];

const allowedTypes: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
};

const maxFileSize = 10 * 1024 * 1024;
const bucket = "staff-hr-documents";

function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(value: string) {
  return new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export default function StaffDocuments({ schoolId, membershipId, staffName, onClose, onNotify }: {
  schoolId: string;
  membershipId: string;
  staffName: string;
  onClose: () => void;
  onNotify: (message: string) => void;
}) {
  const [documents, setDocuments] = useState<StaffDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [documentType, setDocumentType] = useState("contract");

  const load = useCallback(async () => {
    if (!supabase) { setError("The database connection is unavailable."); setLoading(false); return; }
    setLoading(true);
    setError("");
    const { data, error: loadError } = await supabase.rpc("get_school_staff_documents", {
      p_school_id: schoolId,
      p_membership_id: membershipId,
    });
    if (loadError) {
      setError(loadError.message || "Staff documents could not be loaded.");
      setDocuments([]);
    } else {
      setDocuments((data ?? []) as StaffDocument[]);
    }
    setLoading(false);
  }, [schoolId, membershipId]);

  useEffect(() => { void load(); }, [load]);

  const uploadDocument = async (file?: File) => {
    if (!file || !supabase || saving) return;
    const extension = allowedTypes[file.type];
    if (!extension) {
      setError("Choose a PDF, JPG, PNG, DOC or DOCX file.");
      return;
    }
    if (file.size < 1 || file.size > maxFileSize) {
      setError("The document must be smaller than 10 MB.");
      return;
    }

    setSaving(true);
    setError("");
    const documentId = crypto.randomUUID();
    const storagePath = `${schoolId}/${membershipId}/${documentId}.${extension}`;
    const { error: uploadError } = await supabase.storage.from(bucket).upload(storagePath, file, {
      contentType: file.type,
      upsert: false,
    });

    if (uploadError) {
      setError(uploadError.message || "The document could not be uploaded.");
      setSaving(false);
      return;
    }

    const { error: registerError } = await supabase.rpc("register_school_staff_document", {
      p_document_id: documentId,
      p_school_id: schoolId,
      p_membership_id: membershipId,
      p_document_name: file.name,
      p_document_type: documentType,
      p_content_type: file.type,
      p_file_size: file.size,
      p_storage_path: storagePath,
    });

    if (registerError) {
      await supabase.storage.from(bucket).remove([storagePath]);
      setError(registerError.message || "The uploaded document could not be registered.");
      setSaving(false);
      return;
    }

    setSaving(false);
    onNotify("Staff document uploaded securely.");
    await load();
  };

  const downloadDocument = async (document: StaffDocument) => {
    if (!supabase) return;
    setError("");
    const { data, error: signedUrlError } = await supabase.storage.from(bucket).createSignedUrl(document.storage_path, 60);
    if (signedUrlError || !data?.signedUrl) {
      setError(signedUrlError?.message || "A secure download link could not be created.");
      return;
    }
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  };

  const deleteDocument = async (document: StaffDocument) => {
    if (!supabase || saving) return;
    if (!window.confirm(`Delete "${document.document_name}"? This cannot be undone.`)) return;
    setSaving(true);
    setError("");
    const { error: deleteError } = await supabase.rpc("delete_school_staff_document", {
      p_school_id: schoolId,
      p_document_id: document.document_id,
    });
    if (deleteError) {
      setError(deleteError.message || "The document record could not be deleted.");
      setSaving(false);
      return;
    }
    const { error: storageError } = await supabase.storage.from(bucket).remove([document.storage_path]);
    setSaving(false);
    if (storageError) {
      setError("The document record was removed, but private-file cleanup failed. Contact support before retrying.");
      await load();
      return;
    }
    onNotify("Staff document deleted.");
    await load();
  };

  return <div className="workspace-modal-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget && !saving) onClose();
  }}>
    <section className="workspace-modal staff-modal staff-documents-modal" role="dialog" aria-modal="true" aria-labelledby="staff-documents-title">
      <div className="workspace-modal-heading">
        <div>
          <span className="workspace-eyebrow">PRIVATE HR FILES</span>
          <h2 id="staff-documents-title">Documents · {staffName}</h2>
          <p>Only authorised school management can access these files.</p>
        </div>
        <button onClick={onClose} aria-label="Close" disabled={saving}><X size={18}/></button>
      </div>

      <div className="staff-document-upload">
        <label>Document category
          <Select value={documentType} onChange={(event) => setDocumentType(event.target.value)} disabled={saving}>
            {documentTypes.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </Select>
        </label>
        <label className="staff-document-file">
          <input type="file" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx" disabled={saving} onChange={(event) => {
            const file = event.target.files?.[0];
            void uploadDocument(file);
            event.currentTarget.value = "";
          }}/>
          <span>{saving ? <LoaderCircle className="staff-spin" size={15}/> : <Upload size={15}/>} Upload document</span>
        </label>
        <small>PDF, JPG, PNG, DOC or DOCX · Maximum 10 MB</small>
      </div>

      {error && <div className="workspace-form-error"><AlertTriangle size={14}/>{error}</div>}
      <div className="staff-document-list">
        {loading ? <WorkspaceContentSkeleton />
          : documents.length ? documents.map((document) => <article key={document.document_id}>
            <span className="staff-document-icon"><FileText size={17}/></span>
            <div className="staff-document-info">
              <strong>{document.document_name}</strong>
              <small>{documentTypes.find((item) => item.value === document.document_type)?.label ?? "Other"} · {formatSize(Number(document.file_size))} · {formatDate(document.created_at)}</small>
              <small>Uploaded by {document.uploaded_by_name || "School management"}</small>
            </div>
            <div className="staff-document-actions">
              <button type="button" className="workspace-secondary" onClick={() => void downloadDocument(document)} title="Download"><Download size={14}/></button>
              <button type="button" className="workspace-secondary" onClick={() => void deleteDocument(document)} disabled={saving} title="Delete"><Trash2 size={14}/></button>
            </div>
          </article>) : <div className="staff-empty"><FileText size={20}/><strong>No documents uploaded</strong><span>Contracts, appointment letters and other HR records will appear here.</span></div>}
      </div>
      <div className="staff-document-security"><AlertTriangle size={14}/> Files are stored in a private bucket and are not publicly accessible. Download links expire after 60 seconds.</div>
    </section>
  </div>;
}
