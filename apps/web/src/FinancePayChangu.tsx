import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ExternalLink, Link2, RefreshCw, ShieldCheck, Unlink } from "lucide-react";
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
    <div className="fa-paychangu-heading"><div><span>ONLINE FEE COLLECTION</span><h3>PayChangu connection</h3><p>Each school's payments go directly to its own PayChangu merchant account. Provider access can also be revoked in PayChangu Connected Apps.</p></div><span className={"fa-paychangu-status " + (connection.status === "connected" ? "connected" : "disconnected")}>{connection.status === "connected" ? `Connected · ${(connection.mode || "mode unknown").toUpperCase()}` : connection.status === "loading" ? "Checking…" : "Not connected"}</span></div>
    {connection.status === "connected" ? <div className="fa-paychangu-details">
      <div><small>Merchant</small><strong>{connection.merchantName || "Verified PayChangu merchant"}</strong></div>
      <div><small>Account email</small><strong>{connection.merchantEmail || "Not provided"}</strong></div>
      <div><small>Mode</small><strong>{connection.mode || "Unknown"}</strong></div>
      <button type="button" onClick={disconnect} disabled={busy}><Unlink size={14}/>{busy ? "Disconnecting…" : "Disconnect from EduManager"}</button>
    </div> : <div className="fa-paychangu-connect"><p>Connect an existing PayChangu merchant account. You will be redirected to PayChangu to sign in and approve EduManager.</p><button type="button" onClick={connect} disabled={busy || connection.status === "loading"}><Link2 size={15}/>{busy ? "Connecting…" : "Connect PayChangu"}</button></div>}
    <div className="fa-paychangu-guide">
      <div className="fa-paychangu-guide-intro">
        <div>
          <span className="fa-paychangu-guide-eyebrow">SETUP GUIDE</span>
          <h4>Get online fee payments ready</h4>
          <p>Complete these steps in your PayChangu account, then connect it here. You can open each official guide when you need more detail.</p>
        </div>
        <a href="https://dashboard.paychangu.com/" target="_blank" rel="noreferrer">Open PayChangu dashboard <ExternalLink size={13}/></a>
      </div>

      <div className="fa-paychangu-headsup" role="note">
        <AlertTriangle size={17}/>
        <div><strong>Heads-up before going live</strong><p>KYC approval, settlement preferences and fee responsibility are managed in PayChangu. EduManager cannot change those settings for you. The live/test mode used by this connection is also controlled by the EduManager API configuration, so a platform administrator must switch it and redeploy before the school reconnects.</p></div>
      </div>

      <div className="fa-paychangu-steps">
        <article className="fa-paychangu-step">
          <span className="fa-paychangu-step-number">1</span>
          <div><h5>Choose who pays the transaction fee</h5>
            <p>In PayChangu, open <b>Settings → Settlements → Who pays charges</b>. Choose whether the school pays, the parent pays on top, or both share the fee equally. Save the change. It applies to future payments only.</p>
            <a href="https://support.paychangu.com/hc/articles/14/who-pays-the-paychangu-transaction-fees" target="_blank" rel="noreferrer">How to change who pays <ExternalLink size={12}/></a>
          </div>
        </article>
        <article className="fa-paychangu-step">
          <span className="fa-paychangu-step-number">2</span>
          <div><h5>Complete business verification (KYC)</h5>
            <p>From your PayChangu dashboard, select <b>Start Verification</b>. An unregistered business generally needs the owner's details and valid National ID or passport. A registered business may also need its registration certificate, director/shareholder ID and company documents. Submit clear, current documents and wait for approval.</p>
            <div className="fa-paychangu-link-row">
              <a href="https://support.paychangu.com/hc/articles/8/onboarding-compliance-requirements" target="_blank" rel="noreferrer">Documents by business type <ExternalLink size={12}/></a>
              <a href="https://support.paychangu.com/hc/articles/61/tips-for-a-successful-kyc-verification" target="_blank" rel="noreferrer">Avoid KYC rejection <ExternalLink size={12}/></a>
            </div>
          </div>
        </article>
        <article className="fa-paychangu-step">
          <span className="fa-paychangu-step-number">3</span>
          <div><h5>Move from test to live payments</h5>
            <p>First wait until PayChangu shows your verification as <b>Approved</b>. Then switch your PayChangu dashboard to Live Mode. After that, ask your EduManager platform administrator to set the API's <code>PAYCHANGU_MODE</code> to <code>live</code> and deploy the API. Reconnect the school's merchant account here so the connection is created in live mode.</p>
            <div className="fa-paychangu-link-row">
              <a href="https://support.paychangu.com/hc/articles/10/understanding-verification-statuses" target="_blank" rel="noreferrer">Understand verification status <ExternalLink size={12}/></a>
              <a href="https://support.paychangu.com/hc/articles/70/how-to-get-your-paychangu-api-keys" target="_blank" rel="noreferrer">Test vs live API keys <ExternalLink size={12}/></a>
            </div>
            <p className="fa-paychangu-step-note">Your current EduManager connection mode: <b>{connection.mode ? connection.mode.toUpperCase() : "Not available"}</b>. A dashboard switch alone does not change the mode saved on an existing EduManager connection.</p>
          </div>
        </article>
        <article className="fa-paychangu-step">
          <span className="fa-paychangu-step-number">4</span>
          <div><h5>Add the school's settlement bank account</h5>
            <p>In PayChangu, go to <b>Settings → Bank → Add Account</b>. Enter the account name exactly as held by the bank, the account number and the bank name, then save. Double-check the details before using them for settlements.</p>
            <a href="https://support.paychangu.com/hc/articles/1/4/23/how-to-add-a-bank-account-on-paychangu" target="_blank" rel="noreferrer">How to add a bank account <ExternalLink size={12}/></a>
          </div>
        </article>
        <article className="fa-paychangu-step">
          <span className="fa-paychangu-step-number">5</span>
          <div><h5>Choose where collected money should go</h5>
            <p>Open <b>Settings → Settlements</b> and select <b>Bank Account</b> for automatic bank settlement, or <b>Main Balance</b> if you prefer to withdraw manually. Bank settlement is only available after a bank account has been added. Save your choice.</p>
            <a href="https://support.paychangu.com/hc/articles/22/choosing-settlement-methods" target="_blank" rel="noreferrer">Compare settlement methods <ExternalLink size={12}/></a>
          </div>
        </article>
        <article className="fa-paychangu-step">
          <span className="fa-paychangu-step-number">6</span>
          <div><h5>Review payment methods and transaction fees</h5>
            <p>Still under <b>Settings → Settlements</b>, enable the payment options your school wants to accept, such as Airtel Money, TNM Mpamba, bank transfer or cards. Check the current rates before deciding who should cover the fee.</p>
            <div className="fa-paychangu-link-row">
              <a href="https://support.paychangu.com/hc/articles/32/how-to-choose-which-payment-methods-to-enable" target="_blank" rel="noreferrer">Manage payment methods <ExternalLink size={12}/></a>
              <a href="https://support.paychangu.com/hc/articles/13/transaction-fees-breakdown" target="_blank" rel="noreferrer">Transaction fee breakdown <ExternalLink size={12}/></a>
              <a href="https://paychangu.com/pricing" target="_blank" rel="noreferrer">Current pricing <ExternalLink size={12}/></a>
            </div>
          </div>
        </article>
      </div>
      <div className="fa-paychangu-guide-footer"><ShieldCheck size={16}/><p><b>Final check:</b> once everything is configured, reconnect the merchant account if the mode changed, confirm this panel shows <b>Connected · LIVE</b>, then run a small real payment and confirm it appears in PayChangu and the student's EduManager account before announcing online payments to parents.</p></div>
    </div>
    {error && <p className="fa-paychangu-error" role="alert">{error}</p>}
    {notice && <p className="fa-paychangu-notice" role="status">{notice}</p>}
    <button type="button" className="fa-paychangu-refresh" onClick={()=>void load()} disabled={busy}><RefreshCw size={13}/> Refresh status</button>
  </section>;
}
