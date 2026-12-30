import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const legacyEntry = await readFile(new URL("../src/Finance.tsx", import.meta.url), "utf8");
const financeAccounts = await readFile(new URL("../src/FinanceAccounts.tsx", import.meta.url), "utf8");
const accounting = await readFile(new URL("../src/FinanceAccounting.tsx", import.meta.url), "utf8");
const paymentRegister = await readFile(new URL("../src/FinancePaymentRegister.tsx", import.meta.url), "utf8");
const expenses = await readFile(new URL("../src/FinanceExpenses.tsx", import.meta.url), "utf8");
const income = await readFile(new URL("../src/FinanceIncome.tsx", import.meta.url), "utf8");
const reconciliation = await readFile(new URL("../src/FinanceReconciliation.tsx", import.meta.url), "utf8");
const reconciliationMigration = await readFile(new URL("../../../supabase/migrations/20261226195030_school_finance_reconciliation_foundation.sql", import.meta.url), "utf8");

test("the legacy Finance import path delegates to invoice-free student accounts", () => {
  assert.match(legacyEntry, /export \{ default \} from ["']\.\/FinanceAccounts["']/);
  assert.doesNotMatch(legacyEntry, /finance\/invoices|Create invoice|Issue invoice/);
});

test("student fee account requests are scoped to the active school and ignore stale responses", () => {
  assert.match(financeAccounts, /activeScope\.current = \{ schoolId, accessToken, canRead \}/);
  assert.match(financeAccounts, /requestSchoolId/);
  assert.match(financeAccounts, /isCurrent\(\)\) setAccounts\(all\)/);
  assert.match(financeAccounts, /school_id === requestSchoolId/);
  assert.match(financeAccounts, /setAccounts\(\[\]\)/);
});

test("accounting requests also reject responses from a previous school context", () => {
  assert.match(accounting, /activeScope\.current = \{ schoolId, accessToken, canRead \}/);
  assert.match(accounting, /if \(isCurrent\(\)\) \{/);
  assert.match(accounting, /if \(isCurrent\(\)\) setError/);
});

test("the student account screen does not create or issue student invoices", () => {
  assert.doesNotMatch(financeAccounts, /finance\/invoices|Create invoice|Issue invoice/);
  assert.match(financeAccounts, /finance\/account-payments/);
  assert.match(financeAccounts, /finance\/packages/);
});

test("invoice-free finance keeps receipt history, recorded-by details and audited reversals", () => {
  assert.match(financeAccounts, /<FinancePaymentRegister/);
  assert.match(paymentRegister, /finance\/payments/);
  assert.match(paymentRegister, /recordedBy/);
  assert.match(paymentRegister, /finance\/payments\/.*\/reverse/);
  assert.match(paymentRegister, /does not refund or move the money/);
});

test("expense management uses school-scoped APIs and has approval then payment stages", () => {
  assert.match(financeAccounts, /<FinanceExpenses/);
  assert.match(expenses, /finance\/expenses/);
  assert.match(expenses, /submit\("suppliers"/);
  assert.match(expenses, /pending_approval/);
  assert.match(expenses, /Submit for approval/);
  assert.match(expenses, /expenses\/.*\/review/);
  assert.match(expenses, /expenses\/.*\/pay/);
  assert.match(expenses, /accounts payable/i);
  assert.match(expenses, /scope\.current = \{ schoolId, accessToken, canRead \}/);
});

test("accounting command centre distinguishes posted figures and explains payroll accrual coverage", () => {
  assert.match(accounting, /Cash & equivalents · ledger/);
  assert.match(accounting, /Posted income/);
  assert.match(accounting, /Posted expenses/);
  assert.match(accounting, /Payroll approved after the ledger integration is accrued automatically/);
  assert.match(accounting, /pendingPayrollRuns/);
  assert.match(accounting, /payrollReady/);
  assert.match(accounting, /payroll run\(s\) are still draft or missing required accrual\/payment ledger postings/);
});

test("accounting overview nets debit and credit balances rather than hiding contra balances", () => {
  assert.match(accounting, /net_debit_balance\) - Number\(row\.net_credit_balance\)/);
  assert.match(accounting, /net_credit_balance\) - Number\(row\.net_debit_balance\)/);
});

test("non-fee income uses school-scoped recording and immediate balanced ledger posting", () => {
  assert.match(financeAccounts, /<FinanceIncome/);
  assert.match(income, /finance\/income/);
  assert.match(income, /Record income received/);
  assert.match(income, /selected deposit account is debited/);
  assert.match(income, /selected income account is credited/);
  assert.match(income, /scope\.current = \{ schoolId, accessToken, canRead \}/);
});


test("bank reconciliation CSV preview validates headers, date formats, signed amounts and duplicate references before import", () => {
  assert.match(reconciliation, /function parseCsvGrid/);
  assert.match(reconciliation, /function parseCsvDate/);
  assert.match(reconciliation, /YYYY-MM-DD or DD\/MM\/YYYY/);
  assert.match(reconciliation, /function parseCsvMoney/);
  assert.match(reconciliation, /Debit and Credit/);
  assert.match(reconciliation, /Duplicate reference in this CSV/);
  assert.match(reconciliation, /Math\.abs\(Math\.round\(amount \* 100\) - amount \* 100\) > 1e-7/);
  assert.match(reconciliation, /Date is outside this reconciliation period/);
});

test("CSV statement import requires a clean preview and uses the atomic school-scoped batch endpoint", () => {
  assert.match(reconciliation, /csvPreview\.rows\.some\(row=>row\.error\)/);
  assert.match(reconciliation, /lines\/import/);
  assert.match(reconciliation, /Maximum 500 rows and 5 MB/);
  assert.match(reconciliation, /The ledger was not changed/);
  assert.match(reconciliation, /setCsvPreview\(null\)/);
});


test("bank reconciliation reports ageing, unmatched deposits/payments, period history and variance without ledger adjustments", () => {
  assert.match(reconciliation, /Unmatched statement deposits/);
  assert.match(reconciliation, /Unmatched statement payments/);
  assert.match(reconciliation, /Outstanding ledger deposits/);
  assert.match(reconciliation, /Outstanding ledger payments/);
  assert.match(reconciliation, /Expected ledger closing/);
  assert.match(reconciliation, /Statement less expected ledger/);
  assert.match(reconciliation, /Period reconciliation history/);
  assert.match(reconciliation, /ageDays\(line\.transaction_date\)/);
  assert.match(reconciliation, /No adjustment or journal is created automatically/);
});


test("reconciliation analytics expose the individual outstanding posted ledger movements for investigation", () => {
  assert.match(reconciliation, /OUTSTANDING LEDGER MOVEMENT/);
  assert.match(reconciliation, /entry\?\.entry_number/);
  assert.match(reconciliation, /money\(movement,active\.currency_code\)/);
  assert.match(reconciliation, /const unmatchedLedgerLines = workspace\.ledgerLines\.filter/);
});


test("reconciliation exceptions distinguish matching closing balances from fully resolved transactions", () => {
  assert.match(reconciliation, /Closing balances agree, but outstanding items still need review/);
  assert.match(reconciliation, /Closing balances agree and no outstanding movements remain/);
  assert.match(reconciliation, /No exact-amount ledger candidates/);
  assert.match(reconciliation, /money\(Number\(ledger\.debit\)-Number\(ledger\.credit\),active\.currency_code\)/);
});


test("reconciliation workspace ignores stale requests and resets every collection on school changes", () => {
  assert.match(reconciliation, /const requestVersion = useRef\(0\)/);
  assert.match(reconciliation, /const requestId = \+\+requestVersion\.current/);
  assert.match(reconciliation, /if \(requestId !== requestVersion\.current\) return/);
  assert.match(reconciliation, /if \(requestId === requestVersion\.current\) setLoading\(false\)/);
  assert.match(reconciliation, /matchedLedgerLineIds: \[\]/);
});


test("CSV import fingerprints canonicalize statement row order before idempotency checks", () => {
  assert.match(reconciliationMigration, /jsonb_agg\(value order by[\s\S]*transactionDate[\s\S]*description[\s\S]*signedAmount[\s\S]*externalReference/);
  assert.match(reconciliationMigration, /batch_fingerprint := md5\(canonical_lines::text\)/);
});


test("reconciliation sessions and statement lines are guarded by the financial-period state", async () => {
  const safeguards = await readFile(new URL("../../../supabase/migrations/20261226195036_reconciliation_period_safeguards.sql", import.meta.url), "utf8");
  assert.match(safeguards, /new\.status = 'in_progress'[\s\S]*period_status is distinct from 'open'/);
  assert.match(safeguards, /school_finance_reconciliation_period_guard/);
  assert.match(safeguards, /school_finance_reconciliation_line_period_guard/);
  assert.match(safeguards, /reconciliation_row\.status <> 'in_progress'/);
  assert.match(safeguards, /period_status is distinct from 'open'/);
});

test("financial periods cannot close while bank or mobile-money reconciliations remain open", async () => {
  const safeguards = await readFile(new URL("../../../supabase/migrations/20261226195036_reconciliation_period_safeguards.sql", import.meta.url), "utf8");
  assert.match(safeguards, /r\.financial_period_id=p_financial_period_id/);
  assert.match(safeguards, /r\.status='in_progress'/);
  assert.match(safeguards, /Complete all open bank and mobile-money reconciliations before closing this financial period/);
});


test("reconciliation audit history identifies the actor and renders recorded event details", () => {
  assert.match(reconciliation, /actor_user_id: string/);
  assert.match(reconciliation, /ACTOR REFERENCE/);
  assert.match(reconciliation, /event\.actor_user_id\.slice\(0,8\)/);
  assert.match(reconciliation, /Object\.entries\(event\.details/);
  assert.match(reconciliation, /detailSummary/);
});


test("financial period closure requires a reviewed checklist and displays closure metadata", async () => {
  assert.match(accounting, /preparePeriodClose/);
  assert.match(accounting, /openReconciliationCount/);
  assert.match(accounting, /periodReportsReviewed/);
  assert.match(accounting, /periodExceptionsReviewed/);
  assert.match(accounting, /Confirm period closure/);
  assert.match(accounting, /CLOSED BY \/ DATE/);
  assert.match(accounting, /period\.closed_by\.slice\(0,8\)/);
});

test("period closure is serialized against reconciliation writes and recorded in an immutable audit event", async () => {
  const auditMigration = await readFile(new URL("../../../supabase/migrations/20261226195044_financial_period_closure_audit.sql", import.meta.url), "utf8");
  assert.match(auditMigration, /school_financial_period_events/);
  assert.match(auditMigration, /private\.has_school_permission\(school_id,'finance:read'\)/);
  assert.match(auditMigration, /for update;/);
  assert.match(auditMigration, /open_reconciliation_count > 0/);
  assert.match(auditMigration, /insert into public\.school_financial_period_events/);
  assert.match(auditMigration, /'previousStatus'/);
  assert.match(auditMigration, /'newStatus','closed'/);
  assert.match(auditMigration, /'openReconciliationCount'/);
});

const payroll = await readFile(new URL("../src/PayrollManagement.tsx", import.meta.url), "utf8");
const payrollLedger = await readFile(new URL("../../../supabase/migrations/20261230135135_payroll_finance_ledger_integration.sql", import.meta.url), "utf8");

test("payroll payment requires a selected school bank or cash account and records the ledger journal", () => {
  assert.match(payroll, /get_school_payroll_payment_accounts/);
  assert.match(payroll, /p_payment_account_id:paymentAccountId/);
  assert.match(payroll, /Choose bank or cash account/);
  assert.match(payroll, /disabled=\{saving\|\|!reference\.trim\(\)\|\|!paymentAccountId\}/);
  assert.match(payrollLedger, /payroll-accrual-/);
  assert.match(payrollLedger, /payroll-payment-/);
  assert.match(payrollLedger, /employer_contributions_payable/);
});

test("payroll payslips expose PAYE and employee deductions separately", () => {
  assert.match(payroll, /<th>PAYE<\\/th>/);
  assert.match(payroll, /<th>EMPLOYEE DEDUCTIONS<\\/th>/);
  assert.match(payroll, /<span>Employer contributions<\\/span>/);
  assert.match(payroll, /paye\\)\\}/);
});

test("financial period close readiness and database guard include unresolved payroll", () => {
  assert.match(payrollLedger, /pendingPayrollRuns/);
  assert.match(payrollLedger, /guard_school_financial_period_payroll_close/);
  assert.match(payrollLedger, /Resolve % payroll run/);
});
