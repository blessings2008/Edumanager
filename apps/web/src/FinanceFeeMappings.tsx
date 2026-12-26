import { useCallback, useEffect, useRef, useState } from "react";
const API = (import.meta.env.VITE_EDUMANAGER_API_URL || "https://edumanager-api-live.onrender.com").replace(/\/$/, "");
type Mapping = { categoryId: string; name: string; incomeAccountId: string | null };
type Account = { id: string; account_code: string; account_name: string; account_type: string; is_active: boolean; allow_posting: boolean };
export default function FinanceFeeMappings({ schoolId, accessToken, canRead, canWrite, accounts }: {
  schoolId: string; accessToken: string; canRead: boolean; canWrite: boolean; accounts: Account[];
}) {
  const [rows,setRows] = useState<Mapping[]>([]);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  const scope = useRef({schoolId,accessToken,canRead});
  scope.current = {schoolId,accessToken,canRead};
  const load = useCallback(async () => {
    const current = () => scope.current.schoolId === schoolId && scope.current.accessToken === accessToken && scope.current.canRead === canRead;
    if (!canRead) return;
    try {
      const res = await fetch(`${API}/api/v1/schools/${encodeURIComponent(schoolId)}/finance/accounting/fee-mappings`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" });
      const body = await res.json();
      if (!res.ok || !Array.isArray(body.data)) throw new Error("Fee mappings could not be loaded.");
      if (current()) setRows(body.data);
    } catch (e) { if (current()) setError(e instanceof Error ? e.message : "Fee mappings unavailable."); }
  },[schoolId,accessToken,canRead]);
  useEffect(() => { setRows([]); setError(""); setNotice(""); void load(); },[load]);
  async function save(row: Mapping) {
    if (!canWrite || busy || !row.incomeAccountId) return;
    const school = schoolId, token = accessToken;
    const current = () => scope.current.schoolId === school && scope.current.accessToken === token && scope.current.canRead;
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch(`${API}/api/v1/schools/${encodeURIComponent(school)}/finance/accounting/fee-mappings`, {
        method:"POST", headers:{ Authorization:`Bearer ${token}`, "Content-Type":"application/json" },
        body:JSON.stringify({ categoryId:row.categoryId, incomeAccountId:row.incomeAccountId }),
      });
      if (!res.ok) throw new Error("Mapping could not be saved.");
      if (current()) { setNotice("Income account mapping saved."); await load(); }
    } catch (e) { if (current()) setError(e instanceof Error ? e.message : "Mapping failed."); }
    finally { setBusy(false); }
  }
  if (!canRead) return null;
  const income = accounts.filter(a => a.is_active && a.allow_posting && a.account_type === "income");
  return <section className="fa-accounting-panel">
    <div className="fa-accounting-panel-heading"><div><h3>Fee income account mapping</h3><p>Choose the income account used when each fee category is posted.</p></div></div>
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {!rows.length && <p>No active fee categories available.</p>}
    {rows.map(row => <div key={row.categoryId} className="fa-journal-form">
      <label>{row.name}<select disabled={!canWrite || busy} value={row.incomeAccountId ?? ""} onChange={e => setRows(old => old.map(r => r.categoryId === row.categoryId ? {...r,incomeAccountId:e.target.value} : r))}>
        <option value="">Select income account</option>{income.map(a => <option key={a.id} value={a.id}>{a.account_code} · {a.account_name}</option>)}
      </select></label>
      {canWrite && <div className="fa-journal-submit"><button disabled={busy || !row.incomeAccountId} onClick={() => void save(row)}>Save mapping</button></div>}
    </div>)}
  </section>;
}
