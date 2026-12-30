import { useCallback, useEffect, useState } from "react";
import { Link2, RefreshCw, Unlink } from "lucide-react";
import "./finance-paychangu.css";

const API = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");
type Connection = { status: string; merchantName?: string | null; merchantEmail?: string | null; merchantId?: string | null; mode?: string | null; connectedAt?: string | null; lastVerifiedAt?: string | null };
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }

export default function FinancePayChangu({ schoolId, accessToken, canManage }: { schoolId: string; accessToken: string; canManage: boolean }) {
  const [connection, setConnection] = useState<Connection>({ status: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    if (!canManage) return;
    setError("");
    try {
      const response = await fetch(`${API}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/paychangu/connection`, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" }, cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "Connection status could not be loaded.");
      const data = isRecord(body) && isRecord(body.data) ? body.data : null;
      setConnection(data && typeof data.status === "string" ? data as Connection : { status: "not_connected" });
    } catch (e) { setError(e instanceof Error ? e.message : "Connection status could not be loaded."); }
  }, [schoolId, accessToken, canManage]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get("paychangu");
    if (result === "connected") { setNotice("PayChangu account connected successfully."); void load(); }
    else if (result === "error") setError("PayChangu could not connect the account. Please try again.");
    if (result) { params.delete("paychangu"); const query = params.toString(); window.history.replaceState({}, "", window.location.pathname + (query ? `?${query}` : "") + window.location.hash); }
  }, [load]);

  async function connect() {
    if (!canManage || busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/paychangu/connect`, {
        method: "POST", credentials: "include", headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      });
      const body: unknown = await response.json().catch(() => null);
      const data = isRecord(body) && isRecord(body.data) ? body.data : null;
      if (!response.ok || !data || typeof data.authorizationUrl !== "string") throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "PayChangu connection could not be started.");
      window.location.assign(data.authorizationUrl);
    } catch (e) { setError(e instanceof Error ? e.message : "PayChangu connection could not be started."); setBusy(false); }
  }

  async function disconnect() {
    if (!canManage || busy || !window.confirm("Remove this school's PayChangu connection from EduManager? New online fee payments will stop. To fully revoke provider permission, also revoke EduManager under PayChangu Settings → Developer → Connect → Connected Apps.")) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(`${API}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/paychangu/connection`, {
        method: "DELETE", headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(isRecord(body) && typeof body.message === "string" ? body.message : "PayChangu could not be disconnected.");
      setNotice("PayChangu account disconnected."); await load();
    } catch (e) { setError(e instanceof Error ? e.message : "PayChangu could not be disconnected."); }
    finally { setBusy(false); }
  }

  if (!canManage) return null;
  return <section className="fa-paychangu">
    <div className="fa-paychangu-heading"><div><span>ONLINE FEE COLLECTION</span><h3>PayChangu connection</h3><p>Each school's payments go directly to its own PayChangu merchant account. Provider access can also be revoked in PayChangu Connected Apps.</p></div><span className={"fa-paychangu-status " + (connection.status === "connected" ? "connected" : "disconnected")}>{connection.status === "connected" ? "Connected" : connection.status === "loading" ? "Checking…" : "Not connected"}</span></div>
    {connection.status === "connected" ? <div className="fa-paychangu-details">
      <div><small>Merchant</small><strong>{connection.merchantName || "Verified PayChangu merchant"}</strong></div>
      <div><small>Account email</small><strong>{connection.merchantEmail || "Not provided"}</strong></div>
      <div><small>Mode</small><strong>{connection.mode || "Unknown"}</strong></div>
      <button type="button" onClick={disconnect} disabled={busy}><Unlink size={14}/>{busy ? "Disconnecting…" : "Disconnect from EduManager"}</button>
    </div> : <div className="fa-paychangu-connect"><p>Connect an existing PayChangu merchant account. You will be redirected to PayChangu to sign in and approve EduManager.</p><button type="button" onClick={connect} disabled={busy || connection.status === "loading"}><Link2 size={15}/>{busy ? "Connecting…" : "Connect PayChangu"}</button></div>}
    {error && <p className="fa-paychangu-error" role="alert">{error}</p>}
    {notice && <p className="fa-paychangu-notice" role="status">{notice}</p>}
    <button type="button" className="fa-paychangu-refresh" onClick={()=>void load()} disabled={busy}><RefreshCw size={13}/> Refresh status</button>
  </section>;
}
