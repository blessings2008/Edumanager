import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Authorization tests for five SECURITY DEFINER RPCs used by the Overview dashboard:
 *   get_school_staff_leave_requests, get_my_staff_leave_requests, get_school_payroll_runs,
 *   get_school_assessments, get_school_notices.
 *
 * These run against a real, disposable PostgreSQL database. Every production migration in
 * supabase/migrations is applied UNMODIFIED, in order, so the real private.has_school_permission,
 * role-permission mapping and membership/user/school status rules are what is being exercised.
 * The only stand-ins are for schemas Supabase itself provides (auth.users, auth.uid(), auth.jwt(),
 * storage.*) and one seeded "founder" identity that a provisioning migration references.
 *
 * Callers are simulated exactly as PostgREST does: SET LOCAL ROLE authenticated|anon plus the
 * request.jwt.claim.sub setting that auth.uid() reads. Nothing here touches production.
 */

const databaseUrl = process.env.EDUMANAGER_RPC_AUTHORIZATION_TEST_DATABASE_URL;
const skipReason = databaseUrl
  ? false
  : "Set EDUMANAGER_RPC_AUTHORIZATION_TEST_DATABASE_URL to run disposable PostgreSQL RPC authorization tests.";

/**
 * The setup below drops and recreates schemas. Validate the URL's database name before
 * opening a connection or executing any SQL so a misconfigured environment cannot target
 * an ordinary application database.
 */
function assertDisposableTestDatabaseUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Refusing to run destructive RPC authorization setup: the test database URL is invalid.");
  }

  const databasePath = parsed.pathname.startsWith("/") ? parsed.pathname.slice(1) : parsed.pathname;
  const databaseName = decodeURIComponent(databasePath);
  if (
    (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") ||
    !databaseName.endsWith("_test")
  ) {
    throw new Error(
      `Refusing to run destructive RPC authorization setup against database "${databaseName || "(missing)"}". ` +
      "EDUMANAGER_RPC_AUTHORIZATION_TEST_DATABASE_URL must point to a dedicated database whose name ends in _test."
    );
  }

  return databaseName;
}

describe("RPC authorization test database safety", () => {
  it("accepts a dedicated PostgreSQL database ending in _test", () => {
    assert.equal(
      assertDisposableTestDatabaseUrl("postgresql://postgres:postgres@localhost:5432/edumanager_rpc_authorization_test"),
      "edumanager_rpc_authorization_test"
    );
  });

  it("rejects an ordinary application database before destructive setup", () => {
    assert.throws(
      () => assertDisposableTestDatabaseUrl("postgresql://postgres:postgres@localhost:5432/edumanager"),
      /must point to a dedicated database whose name ends in _test/
    );
  });

  it("rejects a URL without a database name", () => {
    assert.throws(
      () => assertDisposableTestDatabaseUrl("postgresql://postgres:postgres@localhost:5432/"),
      /Refusing to run destructive RPC authorization setup/
    );
  });

  describe("student fee accrual posting (real PostgreSQL)", () => {
    const call = `public.post_student_fee_charge('${S1}','99999999-0000-4000-8000-000000000001','99999999-0000-4000-8000-000000000002','2026-12-26'::date)`;
    it("requires an authenticated finance writer and an existing charge", () => {
      rejected({ unauthenticated: true }, call, /Finance write permission required/i);
      rejected({ anonRole: true }, call, /permission denied for function/i);
      for (const person of ["teacher1", "student", "revokedAdmin", "outsiderS2Admin"] as Person[]) {
        rejected({ person }, call, /Finance write permission required/i);
      }
      rejected({ person: "admin" }, call, /valid student fee charge is required/i);
    });
  });

  describe("fee receipt allocation and posting authorization (real PostgreSQL)", () => {
    const payment = "99999999-0000-4000-8000-000000000001";
    const period = "99999999-0000-4000-8000-000000000002";
    const account = "99999999-0000-4000-8000-000000000003";
    const allocate = `public.allocate_fee_payment_to_charges('${S1}','${payment}','[]'::jsonb)`;
    const post = `public.post_allocated_fee_receipt('${S1}','${payment}','${period}','${account}','2026-12-26'::date)`;
    for (const [name, call] of [["allocate", allocate], ["post", post]] as const) {
      it(`refuses to ${name} without an authenticated finance writer`, () => {
        rejected({ unauthenticated: true }, call, /Finance write permission required/i);
        rejected({ anonRole: true }, call, /permission denied for function/i);
        for (const person of ["teacher1", "student", "revokedAdmin", "outsiderS2Admin"] as Person[]) {
          rejected({ person }, call, /Finance write permission required/i);
        }
      });
    }
    it("does not accept an empty allocation set from a finance writer", () => {
      rejected({ person: "admin" }, allocate, /Provide between 1 and 50 charge allocations/i);
    });
    it("does not post a nonexistent receipt", () => {
      rejected({ person: "admin" }, post, /confirmed student-account payment is required/i);
    });
  });

  describe("financial period close readiness (real PostgreSQL)", () => {
    it("enforces the school's base currency on receipts and prevents changing it after finance activity", () => {
      const receiptId = uuid("d", 51);
      const currencyError = runPsql(`
        INSERT INTO public.fee_payments(id,school_id,receipt_number,amount,currency_code,payment_method,paid_at,recorded_by)
        VALUES ('${receiptId}','${S1}','TEST-FOREIGN-CURRENCY-51',1000,'USD','cash','2049-01-10T12:00:00Z','${appUser(people.admin)}')
      `, true);
      assert.match(currencyError, /Currency must match the school accounting currency/i);
      runPsql(`
        INSERT INTO public.fee_payments(school_id,receipt_number,amount,currency_code,payment_method,paid_at,recorded_by)
        VALUES ('${S1}','TEST-BASE-CURRENCY-51',1000,'MWK','cash','2049-01-10T12:00:00Z','${appUser(people.admin)}')
      `);
      const changeError = runPsql(`UPDATE public.schools SET currency_code='USD' WHERE id='${S1}'`, true);
      assert.match(changeError, /School accounting currency cannot be changed after finance activity exists/i);
      assert.equal(runPsql(`SELECT currency_code FROM public.schools WHERE id='${S1}'`), "MWK");
    });

    it("blocks closing a period while expenses still await approval", () => {
      const periodId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_financial_period('${S1}','Pending Expense Close Test','2046-01-01'::date,'2046-12-31'::date)->>'id'
      `));
      const costCentreId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_finance_cost_centre('${S1}','CLOSE-EXP','Close Test Expenses','')->>'id'
      `));
      runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_finance_expense(
          '${S1}',NULL,'Pending approval test expense','2046-03-01'::date,NULL,
          1500,'MWK',
          (SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='utilities'),
          NULL,'Period close test','${costCentreId}'::uuid
        )
      `));
      const readiness = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT public.get_school_financial_period_close_readiness('${S1}','${periodId}'::uuid)::text
      `))) as { pendingExpenses: number; ready: boolean };
      assert.equal(readiness.pendingExpenses, 1);
      assert.equal(readiness.ready, false);
      rejected({ person: "admin" },
        `public.close_school_financial_period('${S1}','${periodId}'::uuid,true,true)`,
        /approve or reject all pending expenses dated in this period/i);
      assert.equal(runPsql(`SELECT status FROM public.school_financial_periods WHERE id='${periodId}'`), "open");
    });

    it("refuses new period-dated finance work after a period is closed", () => {
      const periodId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_financial_period('${S1}','Closed Period Write Guard Test','2048-01-01'::date,'2048-12-31'::date)->>'id'
      `));
      rejected({ person: "admin" },
        `public.close_school_financial_period('${S1}','${periodId}'::uuid,false,true)`,
        /review the financial statements and outstanding exceptions before closing the period/i);
      assert.equal(runPsql(asCaller({ person: "admin" }, `
        SELECT public.close_school_financial_period('${S1}','${periodId}'::uuid,true,true)::text
      `)), "true");
      const costCentreId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_finance_cost_centre('${S1}','CLOSED-WRITE','Closed Period Test','')->>'id'
      `));
      rejected({ person: "admin" }, `public.create_school_finance_expense(
        '${S1}',NULL,'Expense in closed period','2048-03-01'::date,NULL,1000,'MWK',
        (SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='utilities'),
        NULL,'Closed period test','${costCentreId}'::uuid)`,
        /open financial period covering the expense date/i);
      const bankAccountId = runPsql(`SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='bank_accounts'`);
      rejected({ person: "admin" }, `public.create_school_finance_reconciliation(
        '${S1}','${bankAccountId}'::uuid,'${periodId}'::uuid,
        '2048-01-01'::date,'2048-03-31'::date,1000,1000,'MWK','manual','Closed period test')`,
        /statement date range must fit inside an open financial period/i);
      rejected({ person: "admin" }, `public.record_fee_account_payment(
        '${S1}','99999999-0000-4000-8000-000000000099'::uuid,
        '99999999-0000-4000-8000-000000000098'::uuid,1000,'cash',
        '','','2048-03-01T10:00:00Z'::timestamptz,'Closed period test')`,
        /open financial period covering the payment date/i);
    });

    it("blocks closing a period while a bank reconciliation is still in progress", () => {
      const periodId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_financial_period('${S1}','Open Reconciliation Close Test','2047-01-01'::date,'2047-12-31'::date)->>'id'
      `));
      const bankAccountId = runPsql(`SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='bank_accounts'`);
      runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_finance_reconciliation(
          '${S1}','${bankAccountId}'::uuid,'${periodId}'::uuid,
          '2047-01-01'::date,'2047-03-31'::date,1000,1000,'MWK','manual','Period close readiness test'
        )
      `));
      const readiness = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT public.get_school_financial_period_close_readiness('${S1}','${periodId}'::uuid)::text
      `))) as { openReconciliations: number; ready: boolean };
      assert.equal(readiness.openReconciliations, 1);
      assert.equal(readiness.ready, false);
      rejected({ person: "admin" },
        `public.close_school_financial_period('${S1}','${periodId}'::uuid,true,true)`,
        /complete or cancel all in-progress reconciliations before closing this period/i);
      assert.equal(runPsql(`SELECT status FROM public.school_financial_periods WHERE id='${periodId}'`), "open");
    });
  });

  describe("payroll accounting integration (real PostgreSQL)", () => {
    it("posts payroll accruals and full salary settlement, and protects period closure", () => {
      const payrollPeriodId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_financial_period('${S1}','Payroll Accounting 2050','2050-01-01'::date,'2050-12-31'::date)->>'id'
      `));

      runPsql(`
        INSERT INTO public.school_staff_profiles(
          school_id,membership_id,employee_number,job_title,employment_status,start_date,created_by,updated_by
        ) VALUES (
          '${S1}','${membership(3)}','PAYROLL-INT-001','Teacher','active','2050-01-01'::date,
          '${appUser(2)}','${appUser(2)}'
        )
      `);
      runPsql(asCaller({ person: "admin" }, `
        SELECT public.save_school_staff_compensation(
          '${S1}','${membership(3)}'::uuid,100000,'2050-01-01'::date,NULL
        )
      `));
      runPsql(asCaller({ person: "admin" }, `
        SELECT public.save_school_staff_pay_item(
          '${S1}','${membership(3)}'::uuid,NULL,'Meal allowance','allowance',10000,
          '2050-01-01'::date,NULL,true
        )
      `));
      runPsql(asCaller({ person: "admin" }, `
        SELECT public.save_school_staff_pay_item(
          '${S1}','${membership(3)}'::uuid,NULL,'Staff loan repayment','employee_deduction',5000,
          '2050-01-01'::date,NULL,true
        )
      `));
      runPsql(asCaller({ person: "admin" }, `
        SELECT public.save_school_staff_pay_item(
          '${S1}','${membership(3)}'::uuid,NULL,'Employer pension contribution','employer_contribution',8000,
          '2050-01-01'::date,NULL,true
        )
      `));

      const noPeriodError = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_payroll_run('${S1}','2052-01-01'::date)
      `), true);
      assert.match(noPeriodError, /open financial period covering the entire payroll month/i);

      rejected({ person: "teacher1" },
        `public.create_school_payroll_run('${S1}','2050-01-01'::date)`,
        /do not have permission to create payroll runs/i);
      const runId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_payroll_run('${S1}','2050-01-01'::date)::text
      `));
      const totals = runPsql(`
        SELECT concat(total_gross,'|',total_paye,'|',total_employee_deductions,'|',total_net,'|',total_employer_contributions)
        FROM public.school_payroll_runs WHERE school_id='${S1}' AND id='${runId}'::uuid
      `);
      assert.equal(totals, "110000.00|0.00|5000.00|105000.00|8000.00");
      assert.equal(runPsql(`SELECT (to_regprocedure('private.calculate_malawi_monthly_paye(numeric,date)') IS NULL)::text`), "true");

      const selfApproval = runPsql(asCaller({ person: "admin" }, `
        SELECT public.approve_school_payroll_run('${S1}','${runId}'::uuid)
      `), true);
      assert.match(selfApproval, /different authorised user/i);
      const unauthorisedApproval = runPsql(asCaller({ person: "teacher1" }, `
        SELECT public.approve_school_payroll_run('${S1}','${runId}'::uuid)
      `), true);
      assert.match(unauthorisedApproval, /payroll approval and finance write permission/i);

      runPsql(asCaller({ person: "owner" }, `
        SELECT public.approve_school_payroll_run('${S1}','${runId}'::uuid)
      `));
      const accrual = runPsql(`
        SELECT concat(j.status,'|',j.total_debit,'|',j.total_credit)
        FROM public.school_finance_journal_entries j
        WHERE j.school_id='${S1}' AND j.source_type='payroll'
          AND j.source_id='${runId}'::uuid AND j.idempotency_key='payroll-accrual:'||'${runId}'
      `);
      assert.equal(accrual, "posted|118000.00|118000.00");

      const paymentAccounts = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT coalesce(json_agg(json_build_object('id',id,'system_key',system_key)),'[]'::json)
        FROM public.get_school_payroll_payment_accounts('${S1}')
      `))) as { id: string; system_key: string }[];
      const bankAccountId = paymentAccounts.find(account => account.system_key === "bank_accounts")?.id;
      assert.ok(bankAccountId);
      const foreignBankId = runPsql(`
        SELECT id FROM public.school_chart_of_accounts
        WHERE school_id='${S2}' AND system_key='bank_accounts'
      `);
      const missingPaymentConfirmation = runPsql(asCaller({ person: "admin" }, `
        SELECT public.mark_school_payroll_run_paid(
          '${S1}','${runId}'::uuid,'BANK-2050-001','${bankAccountId}'::uuid,'2050-02-01'::date,false
        )
      `), true);
      assert.match(missingPaymentConfirmation, /confirm that the full net payroll amount has already been transferred/i);
      const wrongAccount = runPsql(asCaller({ person: "admin" }, `
        SELECT public.mark_school_payroll_run_paid(
          '${S1}','${runId}'::uuid,'BANK-2050-001','${foreignBankId}'::uuid,'2050-02-01'::date,true
        )
      `), true);
      assert.match(wrongAccount, /select an active school cash, bank or mobile-money ledger account/i);
      const earlyPaymentDate = runPsql(asCaller({ person: "admin" }, `
        SELECT public.mark_school_payroll_run_paid(
          '${S1}','${runId}'::uuid,'BANK-2050-EARLY','${bankAccountId}'::uuid,'2050-01-30'::date,true
        )
      `), true);
      assert.match(earlyPaymentDate, /payment date cannot precede the end of the payroll month/i);

      runPsql(asCaller({ person: "admin" }, `
        SELECT public.mark_school_payroll_run_paid(
          '${S1}','${runId}'::uuid,'BANK-2050-001','${bankAccountId}'::uuid,'2050-02-01'::date,true
        )
      `));
      const payment = runPsql(`
        SELECT concat(j.status,'|',j.total_debit,'|',j.total_credit)
        FROM public.school_finance_journal_entries j
        WHERE j.school_id='${S1}' AND j.source_type='payroll'
          AND j.source_id='${runId}'::uuid AND j.idempotency_key='payroll-payment:'||'${runId}'
      `);
      assert.equal(payment, "posted|105000.00|105000.00");
      const statements = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT public.get_school_financial_statements('${S1}','${payrollPeriodId}'::uuid)::text
      `))) as { cashFlowStatement: { operating: { outflows: number; net: number }; closingCash: number; reconciles: boolean } };
      assert.equal(statements.cashFlowStatement.operating.outflows, 105000);
      assert.equal(statements.cashFlowStatement.operating.net, -105000);
      assert.equal(statements.cashFlowStatement.closingCash, -105000);
      assert.equal(statements.cashFlowStatement.reconciles, true);
      assert.equal(runPsql(`
        SELECT count(*)::text FROM public.school_finance_journal_entries
        WHERE school_id='${S1}' AND source_type='payroll' AND source_id='${runId}'::uuid
          AND status='posted'
      `), "2");
      assert.equal(runPsql(`
        SELECT round(sum(jl.debit-jl.credit),2)::text
        FROM public.school_finance_journal_lines jl
        JOIN public.school_chart_of_accounts a ON a.school_id=jl.school_id AND a.id=jl.account_id
        JOIN public.school_finance_journal_entries j ON j.school_id=jl.school_id AND j.id=jl.journal_entry_id
        WHERE jl.school_id='${S1}' AND a.system_key='net_payroll_payable'
          AND j.source_type='payroll' AND j.source_id='${runId}'::uuid
      `), "0.00");
      assert.equal(runPsql(`
        SELECT concat(round(sum(jl.debit),2),'|',round(sum(jl.credit),2))
        FROM public.school_finance_journal_lines jl
        JOIN public.school_chart_of_accounts a ON a.school_id=jl.school_id AND a.id=jl.account_id
        JOIN public.school_finance_journal_entries j ON j.school_id=jl.school_id AND j.id=jl.journal_entry_id
        WHERE jl.school_id='${S1}' AND a.system_key='employee_deductions_clearing'
          AND j.source_type='payroll' AND j.source_id='${runId}'::uuid
      `), "0.00|5000.00");
      assert.equal(runPsql(`
        SELECT concat(round(sum(jl.debit),2),'|',round(sum(jl.credit),2))
        FROM public.school_finance_journal_lines jl
        JOIN public.school_chart_of_accounts a ON a.school_id=jl.school_id AND a.id=jl.account_id
        JOIN public.school_finance_journal_entries j ON j.school_id=jl.school_id AND j.id=jl.journal_entry_id
        WHERE jl.school_id='${S1}' AND a.system_key='employer_contributions_payable'
          AND j.source_type='payroll' AND j.source_id='${runId}'::uuid
      `), "0.00|8000.00");
      assert.equal(runPsql(`
        SELECT concat(round(sum(jl.debit),2),'|',round(sum(jl.credit),2))
        FROM public.school_finance_journal_lines jl
        JOIN public.school_chart_of_accounts a ON a.school_id=jl.school_id AND a.id=jl.account_id
        JOIN public.school_finance_journal_entries j ON j.school_id=jl.school_id AND j.id=jl.journal_entry_id
        WHERE jl.school_id='${S1}' AND a.system_key='staff_salaries'
          AND j.source_type='payroll' AND j.source_id='${runId}'::uuid
      `), "110000.00|0.00");
      assert.equal(runPsql(`
        SELECT concat(r.status,'|',r.payment_entry_date,'|',(r.accrual_journal_entry_id is not null)::text,
          '|',(r.payment_journal_entry_id is not null)::text)
        FROM public.school_payroll_runs r WHERE r.school_id='${S1}' AND r.id='${runId}'::uuid
      `), "paid|2050-02-01|true|true");
      assert.equal(runPsql(`
        SELECT payment_confirmed::text FROM public.school_payroll_runs
        WHERE school_id='${S1}' AND id='${runId}'::uuid
      `), "true");
      const closedPeriodReadiness = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT public.get_school_financial_period_close_readiness('${S1}','${payrollPeriodId}'::uuid)::text
      `))) as { pendingPayrollRuns: number; unpostedPayroll: number };
      assert.equal(closedPeriodReadiness.pendingPayrollRuns, 0);
      assert.equal(closedPeriodReadiness.unpostedPayroll, 0);
      const duplicatePayment = runPsql(asCaller({ person: "admin" }, `
        SELECT public.mark_school_payroll_run_paid(
          '${S1}','${runId}'::uuid,'BANK-2050-001','${bankAccountId}'::uuid,'2050-02-01'::date,true
        )
      `), true);
      assert.match(duplicatePayment, /only an approved payroll run can be marked as paid/i);

      const selfReversal = runPsql(asCaller({ person: "admin" }, `
        SELECT public.reverse_school_payroll_run(
          '${S1}','${runId}'::uuid,'2050-02-02'::date,'Incorrect payroll payment',true
        )
      `), true);
      assert.match(selfReversal, /someone other than the person who prepared the run/i);
      const missingCashConfirmation = runPsql(asCaller({ person: "owner" }, `
        SELECT public.reverse_school_payroll_run(
          '${S1}','${runId}'::uuid,'2050-02-02'::date,'Incorrect payroll payment',false
        )
      `), true);
      assert.match(missingCashConfirmation, /confirm that no salary payment was made or that the funds were returned/i);
      const earlyReversal = runPsql(asCaller({ person: "owner" }, `
        SELECT public.reverse_school_payroll_run(
          '${S1}','${runId}'::uuid,'2050-01-31'::date,'Incorrect payroll payment',true
        )
      `), true);
      assert.match(earlyReversal, /reversal date cannot precede the original payroll payment date/i);

      const reversal = JSON.parse(runPsql(asCaller({ person: "owner" }, `
        SELECT public.reverse_school_payroll_run(
          '${S1}','${runId}'::uuid,'2050-02-02'::date,'Incorrect payroll payment',true
        )::text
      `))) as { status: string; alreadyReversed: boolean; cashEffectConfirmed: boolean; accrualReversalJournalEntryId: string; paymentReversalJournalEntryId: string };
      assert.equal(reversal.status, "reversed");
      assert.equal(reversal.alreadyReversed, false);
      assert.equal(reversal.cashEffectConfirmed, true);
      const reversalLinks = runPsql(`
        SELECT (r.status='reversed' AND r.reversal_cash_effect_confirmed
          AND accrual_reversal.reversal_of_id=r.accrual_journal_entry_id
          AND payment_reversal.reversal_of_id=r.payment_journal_entry_id
          AND accrual_reversal.status='posted' AND payment_reversal.status='posted')::text
        FROM public.school_payroll_runs r
        JOIN public.school_finance_journal_entries accrual_reversal
          ON accrual_reversal.id=r.accrual_reversal_journal_entry_id AND accrual_reversal.school_id=r.school_id
        JOIN public.school_finance_journal_entries payment_reversal
          ON payment_reversal.id=r.payment_reversal_journal_entry_id AND payment_reversal.school_id=r.school_id
        WHERE r.school_id='${S1}' AND r.id='${runId}'::uuid
      `);
      assert.equal(reversalLinks, "true");
      const repeatedReversal = JSON.parse(runPsql(asCaller({ person: "owner" }, `
        SELECT public.reverse_school_payroll_run(
          '${S1}','${runId}'::uuid,'2050-02-02'::date,'Incorrect payroll payment',true
        )::text
      `))) as { alreadyReversed: boolean };
      assert.equal(repeatedReversal.alreadyReversed, true);
      const conflictingReversal = runPsql(asCaller({ person: "owner" }, `
        SELECT public.reverse_school_payroll_run(
          '${S1}','${runId}'::uuid,'2050-02-02'::date,'Different reason',true
        )
      `), true);
      assert.match(conflictingReversal, /already been reversed with different reversal details/i);
      const reversedStatements = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT public.get_school_financial_statements('${S1}','${payrollPeriodId}'::uuid)::text
      `))) as { cashFlowStatement: { operating: { inflows: number; outflows: number; net: number }; closingCash: number; reconciles: boolean } };
      assert.equal(reversedStatements.cashFlowStatement.operating.inflows, 105000);
      assert.equal(reversedStatements.cashFlowStatement.operating.outflows, 105000);
      assert.equal(reversedStatements.cashFlowStatement.operating.net, 0);
      assert.equal(reversedStatements.cashFlowStatement.closingCash, 0);
      assert.equal(reversedStatements.cashFlowStatement.reconciles, true);
      const reversedCloseReadiness = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT public.get_school_financial_period_close_readiness('${S1}','${payrollPeriodId}'::uuid)::text
      `))) as { pendingPayrollRuns: number; unpostedPayroll: number };
      assert.equal(reversedCloseReadiness.pendingPayrollRuns, 0);
      assert.equal(reversedCloseReadiness.unpostedPayroll, 0);

      const draftPeriodId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_financial_period('${S1}','Payroll Draft Close Guard','2051-01-01'::date,'2051-12-31'::date)->>'id'
      `));
      const draftRunId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_payroll_run('${S1}','2051-01-01'::date)::text
      `));
      const readiness = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT public.get_school_financial_period_close_readiness('${S1}','${draftPeriodId}'::uuid)::text
      `))) as { pendingPayrollRuns: number; unpostedPayroll: number; ready: boolean };
      assert.equal(readiness.pendingPayrollRuns, 1);
      assert.equal(readiness.unpostedPayroll, 0);
      assert.equal(readiness.ready, false);
      const closeError = runPsql(asCaller({ person: "admin" }, `
        SELECT public.close_school_financial_period('${S1}','${draftPeriodId}'::uuid,true,true)
      `), true);
      assert.match(closeError, /approve or void all draft payroll runs/i);
      runPsql(asCaller({ person: "admin" }, `
        SELECT public.void_school_payroll_run('${S1}','${draftRunId}'::uuid,'Test draft payroll void')
      `));
      assert.equal(runPsql(asCaller({ person: "admin" }, `
        SELECT public.close_school_financial_period('${S1}','${draftPeriodId}'::uuid,true,true)::text
      `)), "true");
      assert.equal(runPsql(`SELECT status FROM public.school_financial_periods WHERE id='${draftPeriodId}'::uuid`), "closed");
    });
  });

  describe("payroll liability settlement workflow (real PostgreSQL)", () => {
    it("settles employee deductions and employer contributions against school cash accounts", () => {
      const periodId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_financial_period('${S1}','Payroll Liability Settlement 2053','2053-01-01'::date,'2053-12-31'::date)->>'id'
      `));
      const accounts = JSON.parse(runPsql(`
        SELECT json_agg(json_build_object('id',id,'system_key',system_key))
        FROM public.school_chart_of_accounts WHERE school_id='${S1}'
          AND system_key in ('staff_salaries','employee_deductions_clearing','employer_contributions_payable','bank_accounts')
      `)) as {id:string;system_key:string}[];
      const account = (key:string) => accounts.find(row=>row.system_key===key)?.id;
      const salary = account("staff_salaries");
      const employeeLiability = account("employee_deductions_clearing");
      const employerLiability = account("employer_contributions_payable");
      const bank = account("bank_accounts");
      assert.ok(salary && employeeLiability && employerLiability && bank);
      const foreignBank = runPsql(`
        SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S2}' AND system_key='bank_accounts'
      `);
      const sourceId = uuid("d",61);
      runPsql(asCaller({ person: "admin" }, `
        SELECT public.post_school_finance_journal(
          '${S1}','${periodId}'::uuid,'2053-01-31'::date,'Payroll liability accrual test',
          'manual_journal','${sourceId}'::uuid,'payroll-liability-accrual-61',
          jsonb_build_array(
            jsonb_build_object('accountId','${salary}'::uuid,'debit',15000,'credit',0,'description','Payroll expense'),
            jsonb_build_object('accountId','${employeeLiability}'::uuid,'debit',0,'credit',6000,'description','Employee deductions'),
            jsonb_build_object('accountId','${employerLiability}'::uuid,'debit',0,'credit',9000,'description','Employer contributions')
          )
        )
      `));
      const workspace = () => JSON.parse(runPsql(asCaller({person:"admin"},`
        SELECT public.get_school_payroll_liability_workspace('${S1}')::text
      `))) as {employeeDeductionsOutstanding:number;employerContributionsOutstanding:number};
      assert.equal(workspace().employeeDeductionsOutstanding,6000);
      assert.equal(workspace().employerContributionsOutstanding,9000);

      const noConfirmation = runPsql(asCaller({person:"admin"},`
        SELECT public.record_school_payroll_liability_payment(
          '${S1}','employee_deductions',2500,'${bank}'::uuid,'2053-02-01'::date,'DED-2053-001',false
        )
      `),true);
      assert.match(noConfirmation,/confirm that the liability payment has already been made/i);
      const crossSchool = runPsql(asCaller({person:"admin"},`
        SELECT public.record_school_payroll_liability_payment(
          '${S1}','employee_deductions',2500,'${foreignBank}'::uuid,'2053-02-01'::date,'DED-2053-002',true
        )
      `),true);
      assert.match(crossSchool,/select an active school cash, bank or mobile-money account/i);
      const overpayment = runPsql(asCaller({person:"admin"},`
        SELECT public.record_school_payroll_liability_payment(
          '${S1}','employee_deductions',6001,'${bank}'::uuid,'2053-02-01'::date,'DED-2053-003',true
        )
      `),true);
      assert.match(overpayment,/exceeds the outstanding payroll liability balance/i);

      const employeePayment = JSON.parse(runPsql(asCaller({person:"admin"},`
        SELECT public.record_school_payroll_liability_payment(
          '${S1}','employee_deductions',2500,'${bank}'::uuid,'2053-02-01'::date,'DED-2053-004',true
        )::text
      `))) as {id:string;journalEntryId:string};
      const employerPayment = JSON.parse(runPsql(asCaller({person:"admin"},`
        SELECT public.record_school_payroll_liability_payment(
          '${S1}','employer_contributions',9000,'${bank}'::uuid,'2053-02-02'::date,'EMP-2053-001',true
        )::text
      `))) as {id:string;journalEntryId:string};
      assert.ok(employeePayment.journalEntryId && employerPayment.journalEntryId);
      assert.equal(workspace().employeeDeductionsOutstanding,3500);
      assert.equal(workspace().employerContributionsOutstanding,0);
      assert.equal(runPsql(`
        SELECT count(*)::text FROM public.school_payroll_liability_payments
        WHERE school_id='${S1}' AND id in ('${employeePayment.id}'::uuid,'${employerPayment.id}'::uuid)
          AND journal_entry_id is not null
      `),"2");
      assert.equal(runPsql(`
        SELECT count(*)::text FROM public.school_finance_journal_entries
        WHERE school_id='${S1}' AND id in ('${employeePayment.journalEntryId}'::uuid,'${employerPayment.journalEntryId}'::uuid)
          AND status='posted' AND total_debit=total_credit
      `),"2");
      const closeReadiness = JSON.parse(runPsql(asCaller({person:"admin"},`
        SELECT public.get_school_financial_period_close_readiness('${S1}','${periodId}'::uuid)::text
      `))) as {unpostedPayroll:number};
      assert.equal(closeReadiness.unpostedPayroll,0);
    });
  });

  describe("school expense ledger workflow (real PostgreSQL)", () => {
    it("records an expense, enforces separate approval, and posts both accrual and payment journals", () => {
      const periodId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_financial_period('${S1}','Expense Test Period','2026-01-01'::date,'2026-12-31'::date)->>'id'
      `));
      const supplierId = runPsql(asCaller({ person: "admin" }, `
        SELECT (public.create_school_finance_supplier('${S1}','Fixture Supplier',NULL,NULL,'+265 999 000 000',NULL,NULL)->>'id')
      `));
      const costCentreId = runPsql(asCaller({ person: "admin" }, `
        SELECT (public.create_school_finance_cost_centre('${S1}','ADMIN','Administration','Integration test')->>'id')
      `));
      rejected({ person: "admin" }, `public.create_school_finance_expense(
        '${S1}','${supplierId}'::uuid,'Foreign currency expense','2026-12-26'::date,NULL,
        12500.50,'USD',
        (SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='utilities'),
        'ESCOM-USD','Currency guard test','${costCentreId}'::uuid)`,
        /expense currency must match the school accounting currency/i);
      const expenseId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_finance_expense(
          '${S1}','${supplierId}'::uuid,'December electricity bill','2026-12-26'::date,NULL,
          12500.50,'MWK',
          (SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='utilities'),
          'ESCOM-TEST','Integration test expense','${costCentreId}'::uuid
        )->>'id'
      `));
      assert.match(periodId, /^[0-9a-f-]{36}$/i);
      assert.match(supplierId, /^[0-9a-f-]{36}$/i);
      assert.match(expenseId, /^[0-9a-f-]{36}$/i);

      // The requester cannot approve their own expense, even with finance:write.
      rejected({ person: "admin" },
        `public.review_school_finance_expense('${S1}','${expenseId}'::uuid,'approve',NULL)`,
        /cannot approve their own expense/i);

      const approval = runPsql(asCaller({ person: "owner" }, `
        SELECT public.review_school_finance_expense('${S1}','${expenseId}'::uuid,'approve',NULL)->>'status'
      `));
      assert.equal(approval, "approved");

      const payment = runPsql(asCaller({ person: "owner" }, `
        SELECT public.pay_school_finance_expense(
          '${S1}','${expenseId}'::uuid,
          (SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='cash_on_hand'),
          'cash','2026-12-26'::date,'CASH-TEST'
        )->>'status'
      `));
      assert.equal(payment, "paid");

      const status = runPsql(`SELECT status FROM public.school_finance_expenses WHERE school_id='${S1}' AND id='${expenseId}'`);
      assert.equal(status, "paid");
      const journals = runPsql(`SELECT count(*) FROM public.school_finance_journal_entries WHERE school_id='${S1}' AND (
        id=(SELECT journal_entry_id FROM public.school_finance_expenses WHERE id='${expenseId}')
        OR id=(SELECT payment_journal_entry_id FROM public.school_finance_expenses WHERE id='${expenseId}')
      )`);
      assert.equal(journals, "2");
      const totals = runPsql(`SELECT (sum(total_debit)=sum(total_credit))::text FROM public.school_finance_journal_entries
        WHERE school_id='${S1}' AND id IN (
          (SELECT journal_entry_id FROM public.school_finance_expenses WHERE id='${expenseId}'),
          (SELECT payment_journal_entry_id FROM public.school_finance_expenses WHERE id='${expenseId}')
        )`);
      assert.equal(totals, "true");
      const taggedExpense = runPsql(`SELECT (count(*)=1)::text
        FROM public.school_finance_expenses e
        JOIN public.school_finance_journal_lines jl
          ON jl.school_id=e.school_id AND jl.journal_entry_id=e.journal_entry_id
        WHERE e.school_id='${S1}' AND e.id='${expenseId}'
          AND jl.account_id=e.expense_account_id AND jl.cost_centre_id=e.cost_centre_id`);
      assert.equal(taggedExpense, "true");
    });

    it("allows separate cost-centre budget allocations for the same expense account", () => {
      const periodId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_financial_period('${S1}','Budget Test Period','2028-01-01'::date,'2028-12-31'::date)->>'id'
      `));
      const adminCentre = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_finance_cost_centre('${S1}','BUD-ADMIN','Budget Administration','')->>'id'
      `));
      const teachingCentre = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_finance_cost_centre('${S1}','BUD-TEACH','Budget Teaching','')->>'id'
      `));
      const result = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_finance_budget('${S1}','${periodId}'::uuid,'2028 Operating Budget',
          jsonb_build_array(
            jsonb_build_object('accountId',(SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='utilities'),'costCentreId','${adminCentre}','department','Budget Administration','amount',100000),
            jsonb_build_object('accountId',(SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='utilities'),'costCentreId','${teachingCentre}','department','Budget Teaching','amount',150000)
          ))::text
      `))) as { budgetId: string; lineCount: number; totalBudget: number };
      assert.equal(result.lineCount, 2);
      assert.equal(Number(result.totalBudget), 250000);
      const lines = runPsql(`SELECT count(*) FROM public.school_finance_budget_lines WHERE school_id='${S1}' AND budget_id='${result.budgetId}'`);
      assert.equal(lines, "2");
    });

    it("preserves cost-centre attribution when reversing a manual journal", () => {
      const periodId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_financial_period('${S1}','Reversal Test Period','2029-01-01'::date,'2029-12-31'::date)->>'id'
      `));
      const centreId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_finance_cost_centre('${S1}','REV-ADMIN','Reversal Administration','')->>'id'
      `));
      const journalId = runPsql(asCaller({ person: "admin" }, `
        SELECT (public.post_school_finance_journal(
          '${S1}','${periodId}'::uuid,'2029-02-01'::date,'Test cost-centre journal','manual',NULL,
          'cost-centre-reversal-test',
          jsonb_build_array(
            jsonb_build_object('accountId',(SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='utilities'),
              'costCentreId','${centreId}','description','Utilities','debit',2000,'credit',0),
            jsonb_build_object('accountId',(SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='cash_on_hand'),
              'description','Cash payment','debit',0,'credit',2000)
          ))->>'id')
      `));
      rejected({ person: "admin" },
        `public.reverse_manual_finance_journal(
          '${S1}','${journalId}'::uuid,'${periodId}'::uuid,'2029-02-02'::date,'Missing cash confirmation',false
        )`,
        /confirm the opposite journal and any cash, bank or mobile-money movement are correct/i);
      rejected({ person: "admin" },
        `public.reverse_manual_finance_journal(
          '${S1}','${journalId}'::uuid,'${periodId}'::uuid,'2029-01-31'::date,'Before original journal',true
        )`,
        /reversal date cannot precede the original journal date/i);
      const reversalId = runPsql(asCaller({ person: "admin" }, `
        SELECT (public.reverse_manual_finance_journal(
          '${S1}','${journalId}'::uuid,'${periodId}'::uuid,'2029-02-02'::date,'Integration reversal',true
        )->>'id')
      `));
      const preserved = runPsql(`SELECT (count(*)=1)::text
        FROM public.school_finance_journal_lines
        WHERE school_id='${S1}' AND journal_entry_id='${reversalId}'
          AND account_id=(SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='utilities')
          AND cost_centre_id='${centreId}'::uuid AND credit=2000 AND debit=0`);
      assert.equal(preserved, "true");
      const originalStatus = runPsql(`SELECT status FROM public.school_finance_journal_entries WHERE school_id='${S1}' AND id='${journalId}'`);
      assert.equal(originalStatus, "posted");
      const linked = runPsql(`SELECT (reversal_of_id='${journalId}'::uuid)::text FROM public.school_finance_journal_entries WHERE school_id='${S1}' AND id='${reversalId}'`);
      assert.equal(linked, "true");
      assert.equal(runPsql(`SELECT (metadata->>'cash_effect_confirmed')::boolean::text
        FROM public.audit_events WHERE school_id='${S1}'
          AND action='finance.manual_journal.reversed' AND entity_id='${journalId}'::uuid`), "true");
    });

    it("records non-fee income and posts a balanced cash/bank-to-income journal", () => {
      const periodId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_financial_period('${S1}','Income Test Period','2027-01-01'::date,'2027-12-31'::date)->>'id'
      `));
      rejected({ person: "admin" }, `public.record_school_finance_income(
        '${S1}','grant','Foreign currency grant','2027-02-01'::date,50000,'USD',
        (SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='grants_donations'),
        (SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='bank_accounts'),
        'bank_transfer','GRANT-USD','Income currency guard test')`,
        /income currency must match the school accounting currency/i);
      const incomeId = runPsql(asCaller({ person: "admin" }, `
        SELECT (public.record_school_finance_income(
          '${S1}','grant','Community education grant','2027-02-01'::date,50000,'MWK',
          (SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='grants_donations'),
          (SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='bank_accounts'),
          'bank_transfer','GRANT-TEST','Income integration test'
        )->>'id')
      `));
      assert.match(incomeId, /^[0-9a-f-]{36}$/i);
      const status = runPsql(`SELECT (i.journal_entry_id IS NOT NULL AND j.status='posted')::text
        FROM public.school_finance_income_records i
        JOIN public.school_finance_journal_entries j ON j.school_id=i.school_id AND j.id=i.journal_entry_id
        WHERE i.school_id='${S1}' AND i.id='${incomeId}'`);
      assert.equal(status, "true");
      const totals = runPsql(`SELECT (j.total_debit=j.total_credit)::text
        FROM public.school_finance_income_records i
        JOIN public.school_finance_journal_entries j ON j.school_id=i.school_id AND j.id=i.journal_entry_id
        WHERE i.school_id='${S1}' AND i.id='${incomeId}'`);
      assert.equal(totals, "true");
      const cashFlow = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT public.get_school_financial_statements('${S1}','${periodId}'::uuid)->'cashFlowStatement'::text
      `))) as { operating: { net: number }; investing: { net: number }; financing: { net: number }; openingCash: number; closingCash: number; netChange: number; reconciles: boolean };
      assert.equal(cashFlow.operating.net, 50000);
      assert.equal(cashFlow.investing.net, 0);
      assert.equal(cashFlow.financing.net, 0);
      assert.equal(cashFlow.closingCash - cashFlow.openingCash, 50000);
      assert.equal(cashFlow.netChange, 50000);
      assert.equal(cashFlow.reconciles, true);

      rejected({ person: "admin" },
        `public.reverse_school_finance_income('${S1}','${incomeId}'::uuid,'2027-02-02'::date,'Missing cash confirmation',false)`,
        /confirm that no funds were received for this income or that the funds were returned/i);
      rejected({ person: "admin" },
        `public.reverse_school_finance_income('${S1}','${incomeId}'::uuid,'2027-01-31'::date,'Before original income',true)`,
        /reversal date cannot precede the original income journal date/i);
      const reversal = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT public.reverse_school_finance_income(
          '${S1}','${incomeId}'::uuid,'2027-02-02'::date,'Duplicate grant receipt',true
        )::text
      `))) as { status: string; reversalJournalEntryId: string; alreadyReversed: boolean; cashEffectConfirmed: boolean };
      assert.equal(reversal.status, "reversed");
      assert.equal(reversal.cashEffectConfirmed, true);
      assert.equal(reversal.alreadyReversed, false);
      const audit = runPsql(`SELECT (i.reversed_at IS NOT NULL AND i.reversed_by IS NOT NULL
        AND i.reversal_reason='Duplicate grant receipt' AND i.reversal_cash_effect_confirmed
        AND original.status='posted' AND reversal.status='posted'
        AND reversal.reversal_of_id=original.id)::text
        FROM public.school_finance_income_records i
        JOIN public.school_finance_journal_entries original
          ON original.school_id=i.school_id AND original.id=i.journal_entry_id
        JOIN public.school_finance_journal_entries reversal
          ON reversal.school_id=i.school_id AND reversal.id=i.reversal_journal_entry_id
        WHERE i.school_id='${S1}' AND i.id='${incomeId}'`);
      assert.equal(audit, "true");
      const repeated = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT public.reverse_school_finance_income(
          '${S1}','${incomeId}'::uuid,'2027-02-03'::date,'Retry duplicate reversal',true
        )::text
      `))) as { reversalJournalEntryId: string; alreadyReversed: boolean };
      assert.equal(repeated.alreadyReversed, true);
      assert.equal(repeated.reversalJournalEntryId, reversal.reversalJournalEntryId);
      const netCash = runPsql(`SELECT round(sum(l.debit-l.credit),2)::text
        FROM public.school_finance_income_records i
        JOIN public.school_chart_of_accounts a ON a.school_id=i.school_id AND a.system_key='bank_accounts'
        JOIN public.school_finance_journal_lines l ON l.school_id=a.school_id AND l.account_id=a.id
        JOIN public.school_finance_journal_entries j ON j.school_id=l.school_id AND j.id=l.journal_entry_id
        WHERE i.school_id='${S1}' AND i.id='${incomeId}'
          AND j.id IN (i.journal_entry_id,i.reversal_journal_entry_id) AND j.status='posted'`);
      assert.equal(netCash, "0.00");
    });

    it("does not allow a school administrator to create an expense in another school's ledger", () => {
      rejected({ person: "admin" },
        `public.create_school_finance_expense(
          '${S2}',NULL,'Cross-school expense','2026-12-26'::date,NULL,100,'MWK',
          (SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S2}' AND system_key='utilities'),NULL,NULL
        )`,
        /permission/i);
    });
  });

});

const migrationsDir = fileURLToPath(new URL("../../../supabase/migrations/", import.meta.url));
const migrationFiles = readdirSync(migrationsDir).filter((name) => name.endsWith(".sql")).sort();

function psqlArgs(url: string, files: string[]): string[] {
  return ["--no-psqlrc", "--quiet", "--tuples-only", "--no-align", "--set", "ON_ERROR_STOP=1",
    ...files.flatMap((file) => ["--file", file]), "--dbname", url];
}

function runPsql(sql: string, expectFailure = false): string {
  assert.ok(databaseUrl);
  const result = spawnSync("psql", [...psqlArgs(databaseUrl, []), "--file", "-"], { input: sql, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (expectFailure) {
    assert.notEqual(result.status, 0, "Expected PostgreSQL to reject the operation.");
    return result.stderr;
  }
  assert.equal(result.status, 0, `psql failed: ${result.stderr}`);
  return result.stdout.trim();
}

// ---- Deterministic, clearly synthetic identifiers -------------------------------------------
const uuid = (prefix: string, n: number) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const appUser = (n: number) => uuid("1", n);
const authUser = (n: number) => uuid("2", n);
const school = (n: number) => uuid("3", n);
const membership = (n: number) => uuid("4", n);
const leave = (n: number) => uuid("5", n);
const payroll = (n: number) => uuid("6", n);
const year = (n: number) => uuid("7", n);
const term = (n: number) => uuid("8", n);
const klass = (n: number) => uuid("9", n);
const subject = (n: number) => uuid("a", n);
const assessment = (n: number) => uuid("b", n);
const notice = (n: number) => uuid("c", n);

const S1 = school(1);          // the school under test
const S2 = school(2);          // another school
const S3 = school(3);          // a suspended school

// Identities. n is shared by app user, auth user and (where relevant) membership.
const people = {
  owner: 1, admin: 2, teacher1: 3, teacher2: 4, student: 5, outsiderS2Admin: 6,
  revokedAdmin: 7, suspendedAdmin: 8, invitedAdmin: 9, disabledUserAdmin: 10,
  suspendedSchoolAdmin: 11, narrowedTeacher: 12, nobody: 13,
} as const;
type Person = keyof typeof people;
const sub = (person: Person) => authUser(people[person]);

const FOUNDER_AUTH_ID = "0f010e28-cfeb-4bef-845c-fc548dc07167";   // referenced by a provisioning migration
const FOUNDER_APP_ID = "03457799-8fc5-43f5-af03-1d357a38c5ae";

const SUPABASE_STANDINS = `
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN EXECUTE 'CREATE ROLE anon NOLOGIN'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN EXECUTE 'CREATE ROLE authenticated NOLOGIN'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN EXECUTE 'CREATE ROLE service_role NOLOGIN'; END IF;
END
$roles$;
DROP SCHEMA IF EXISTS public CASCADE;
DROP SCHEMA IF EXISTS auth CASCADE;
DROP SCHEMA IF EXISTS private CASCADE;
DROP SCHEMA IF EXISTS storage CASCADE;
CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
GRANT ALL ON SCHEMA public TO PUBLIC;
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id text primary key, name text not null, public boolean not null default false, file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text not null references storage.buckets(id), name text not null, unique(bucket_id,name));
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE
AS $$ SELECT CASE WHEN strpos(name,'/')=0 THEN ARRAY[]::text[] ELSE string_to_array(regexp_replace(name,'/[^/]*$',''),'/') END $$;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO authenticated;
GRANT SELECT,INSERT,DELETE ON storage.objects TO authenticated;
GRANT USAGE ON SCHEMA private TO authenticated;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE
AS $$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$;
GRANT USAGE ON SCHEMA auth TO authenticated;
GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
GRANT EXECUTE ON FUNCTION auth.jwt() TO authenticated;
`;

const FOUNDER_SEED = `
INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${FOUNDER_AUTH_ID}', 'founder@authz-fixture.invalid', now());
INSERT INTO public.users (id, email, full_name, auth_user_id) VALUES ('${FOUNDER_APP_ID}', 'founder@authz-fixture.invalid', 'Fixture Founder', '${FOUNDER_AUTH_ID}');
`;

function personRows(): string {
  const disabled: Person = "disabledUserAdmin";
  return (Object.keys(people) as Person[]).map((person) => {
    const n = people[person];
    return `('${appUser(n)}','${person.toLowerCase()}@authz-fixture.invalid','Fixture ${person}','${authUser(n)}','${person === disabled ? "disabled" : "active"}')`;
  }).join(",\n  ");
}

function buildFixtures(): string {
  const m = (n: number, schoolId: string, person: Person, role: string, status = "active", override = "NULL") =>
    `('${membership(n)}','${schoolId}','${appUser(people[person])}','${role}','${status}',${override})`;
  return `
INSERT INTO auth.users (id, email, email_confirmed_at)
SELECT auth_user_id, email, now() FROM (VALUES
  ${(Object.keys(people) as Person[]).map((p) => `('${authUser(people[p])}'::uuid,'${p.toLowerCase()}@authz-fixture.invalid')`).join(",\n  ")}
) AS t(auth_user_id, email);

INSERT INTO public.users (id, email, full_name, auth_user_id, status) VALUES
  ${personRows()};

INSERT INTO public.schools (id, name, slug, status) VALUES
  ('${S1}','Authz School One','authz-school-one','active'),
  ('${S2}','Authz School Two','authz-school-two','active'),
  ('${S3}','Authz Suspended School','authz-suspended-school','suspended');

INSERT INTO public.school_memberships (id, school_id, user_id, role, status, permissions_override) VALUES
  ${[
    m(1, S1, "owner", "school_owner"),
    m(2, S1, "admin", "school_admin"),
    m(3, S1, "teacher1", "teacher"),
    m(4, S1, "teacher2", "teacher"),
    m(5, S1, "student", "student"),
    m(6, S2, "outsiderS2Admin", "school_admin"),
    m(7, S1, "revokedAdmin", "school_admin", "revoked"),
    m(8, S1, "suspendedAdmin", "school_admin", "suspended"),
    m(9, S1, "invitedAdmin", "school_admin", "invited"),
    m(10, S1, "disabledUserAdmin", "school_admin"),
    m(11, S3, "suspendedSchoolAdmin", "school_admin"),
    // Active teacher whose permissions were narrowed by an administrator to school:read only.
    m(12, S1, "narrowedTeacher", "teacher", "active", "ARRAY['school:read']::text[]"),
  ].join(",\n  ")};

-- Leave requests. S1: teacher1 x2, teacher2 x1, admin x1. S2: the outsider's own request.
INSERT INTO public.school_staff_leave_requests (id, school_id, membership_id, leave_type, start_date, end_date, reason, status, reviewed_by, reviewed_at) VALUES
  ('${leave(1)}','${S1}','${membership(3)}','annual',  DATE '2027-01-05', DATE '2027-01-06','Teacher one pending leave',  'pending',  NULL, NULL),
  ('${leave(2)}','${S1}','${membership(3)}','sick',    DATE '2027-02-02', DATE '2027-02-03','Teacher one approved leave', 'approved', '${appUser(people.admin)}', now()),
  ('${leave(3)}','${S1}','${membership(4)}','annual',  DATE '2027-03-02', DATE '2027-03-03','Teacher two pending leave',  'pending',  NULL, NULL),
  ('${leave(4)}','${S1}','${membership(2)}','unpaid',  DATE '2027-04-05', DATE '2027-04-06','Administrator pending leave','pending',  NULL, NULL),
  ('${leave(5)}','${S2}','${membership(6)}','annual',  DATE '2027-01-05', DATE '2027-01-06','School two outsider leave',  'pending',  NULL, NULL);

-- Payroll runs. S1: draft + void. S2: draft.
INSERT INTO public.school_payroll_runs (id, school_id, period_start, period_end, status, created_by) VALUES
  ('${payroll(1)}','${S1}', DATE '2026-10-01', DATE '2026-10-31', 'draft', '${appUser(people.admin)}'),
  ('${payroll(2)}','${S1}', DATE '2026-11-01', DATE '2026-11-30', 'void',  '${appUser(people.admin)}'),
  ('${payroll(3)}','${S2}', DATE '2026-10-01', DATE '2026-10-31', 'draft', '${appUser(people.outsiderS2Admin)}');

-- Academic structure and assessments. S1: draft + published. S2: one draft.
INSERT INTO public.academic_years (id, school_id, name, starts_on, ends_on) VALUES
  ('${year(1)}','${S1}','2026 S1', DATE '2026-01-01', DATE '2026-12-31'),
  ('${year(2)}','${S2}','2026 S2', DATE '2026-01-01', DATE '2026-12-31');
INSERT INTO public.academic_terms (id, school_id, academic_year_id, name, starts_on, ends_on) VALUES
  ('${term(1)}','${S1}','${year(1)}','Term 1', DATE '2026-01-01', DATE '2026-04-30'),
  ('${term(2)}','${S2}','${year(2)}','Term 1', DATE '2026-01-01', DATE '2026-04-30');
INSERT INTO public.school_classes (id, school_id, academic_year_id, name) VALUES
  ('${klass(1)}','${S1}','${year(1)}','Form 1'),
  ('${klass(2)}','${S2}','${year(2)}','Form 1');
INSERT INTO public.school_subjects (id, school_id, code, name, created_by, updated_by) VALUES
  ('${subject(1)}','${S1}','MTH','Mathematics','${appUser(people.admin)}','${appUser(people.admin)}'),
  ('${subject(2)}','${S2}','MTH','Mathematics','${appUser(people.outsiderS2Admin)}','${appUser(people.outsiderS2Admin)}');
INSERT INTO public.school_assessments (id, school_id, academic_year_id, term_id, class_id, subject_id, title, assessment_type, assessment_date, total_marks, status, published_at, created_by, updated_by) VALUES
  ('${assessment(1)}','${S1}','${year(1)}','${term(1)}','${klass(1)}','${subject(1)}','S1 draft assessment','test', DATE '2026-03-01', 50,'draft',     NULL,  '${appUser(people.admin)}','${appUser(people.admin)}'),
  ('${assessment(2)}','${S1}','${year(1)}','${term(1)}','${klass(1)}','${subject(1)}','S1 published assessment','test', DATE '2026-03-08', 50,'published', now(),'${appUser(people.admin)}','${appUser(people.admin)}'),
  ('${assessment(3)}','${S2}','${year(2)}','${term(2)}','${klass(2)}','${subject(2)}','S2 draft assessment','test', DATE '2026-03-01', 50,'draft',     NULL,  '${appUser(people.outsiderS2Admin)}','${appUser(people.outsiderS2Admin)}');

-- Notices. S1: draft, published, archived. S2: published.
INSERT INTO public.school_notices (id, school_id, title, body, category, audience, status, published_at, archived_at, created_by, updated_by) VALUES
  ('${notice(1)}','${S1}','S1 draft notice',    'Draft notice body for school one',     'academic','all_school','draft',     NULL,  NULL,  '${appUser(people.admin)}','${appUser(people.admin)}'),
  ('${notice(2)}','${S1}','S1 published notice','Published notice body for school one', 'events',  'all_school','published', now(), NULL,  '${appUser(people.admin)}','${appUser(people.admin)}'),
  ('${notice(3)}','${S1}','S1 archived notice', 'Archived notice body for school one',  'events',  'all_school','archived',  now(), now(), '${appUser(people.admin)}','${appUser(people.admin)}'),
  ('${notice(4)}','${S2}','S2 published notice','Published notice body for school two', 'events',  'all_school','published', now(), NULL,  '${appUser(people.outsiderS2Admin)}','${appUser(people.outsiderS2Admin)}');
`;
}

// ---- Calling an RPC as a specific identity ---------------------------------------------------
type Caller = { person: Person } | { unauthenticated: true } | { anonRole: true };

function asCaller(caller: Caller, statement: string): string {
  if ("anonRole" in caller) return `BEGIN; SET LOCAL ROLE anon; ${statement}; ROLLBACK;`;
  if ("unauthenticated" in caller) return `BEGIN; SET LOCAL ROLE authenticated; ${statement}; ROLLBACK;`;   // valid role, no JWT subject
  return `BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '${sub(caller.person)}'; ${statement}; ROLLBACK;`;
}

/** Returns the sorted, comma-joined values of `column` produced by the RPC for this caller. */
function rows(caller: Caller, call: string, column: string): string {
  return runPsql(asCaller(caller, `SELECT coalesce(string_agg(${column}::text, ',' ORDER BY ${column}::text), '') FROM ${call}`));
}
/** Asserts the RPC raises, and that it is the function's own authorization message (not some unrelated SQL error). */
function rejected(caller: Caller, call: string, message: RegExp): void {
  const stderr = runPsql(asCaller(caller, `SELECT count(*) FROM ${call}`), true);
  assert.match(stderr, message);
}
const sorted = (...values: string[]) => [...values].sort().join(",");

describe("RPC authorization on a real PostgreSQL database (production migrations applied unmodified)", { skip: skipReason, timeout: 300_000 }, () => {
  before(() => {
    assert.ok(databaseUrl);
    // This must remain the first operation in setup: all following SQL is destructive.
    assertDisposableTestDatabaseUrl(databaseUrl);
    runPsql(SUPABASE_STANDINS);
    // All production migrations, in order, in one psql session. The founder identity a provisioning
    // migration points at is seeded just before it (production already has it).
    const founderIndex = migrationFiles.findIndex((name) => name.startsWith("20261213163657_"));
    assert.ok(founderIndex > 0, "expected the founder provisioning migration to be present");
    const before = migrationFiles.slice(0, founderIndex).map((name) => migrationsDir + name);
    const after = migrationFiles.slice(founderIndex).map((name) => migrationsDir + name);
    const run = (files: string[]) => {
      const result = spawnSync("psql", psqlArgs(databaseUrl as string, files), { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
      assert.equal(result.status, 0, `migration failed: ${result.stderr}`);
    };
    run(before);
    runPsql(FOUNDER_SEED);
    run(after);
    runPsql(buildFixtures());
    // Guard against a vacuous suite: the five functions must exist and be SECURITY DEFINER.
    const definer = runPsql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.prosecdef AND p.proname IN ('get_school_staff_leave_requests','get_my_staff_leave_requests','get_school_payroll_runs','get_school_assessments','get_school_notices')`);
    assert.equal(definer, "5");
  });


  describe("bank and mobile-money reconciliation workflow (real PostgreSQL)", () => {
    it("matches statement movements to posted ledger lines and completes with an auditable zero variance", () => {
      const periodId = runPsql(asCaller({ person: "admin" }, `
        SELECT public.create_school_financial_period('${S1}','Reconciliation Integration Period','2039-01-01'::date,'2040-12-31'::date)->>'id'
      `));
      const bankAccountId = runPsql(`SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='bank_accounts'`);
      const incomeAccountId = runPsql(`SELECT id FROM public.school_chart_of_accounts WHERE school_id='${S1}' AND system_key='other_income'`);
      rejected({ person: "admin" }, `public.create_school_finance_reconciliation(
        '${S1}','${bankAccountId}'::uuid,'${periodId}'::uuid,
        '2040-01-01'::date,'2040-12-31'::date,1000,1000,'USD','manual','Foreign currency statement')`,
        /reconciliation currency must match the school accounting currency/i);
      const openingBalance = Number(runPsql(`
        SELECT coalesce(sum(jl.debit-jl.credit),0)::numeric(16,2)
        FROM public.school_finance_journal_lines jl
        JOIN public.school_finance_journal_entries j
          ON j.id=jl.journal_entry_id AND j.school_id=jl.school_id
        WHERE jl.school_id='${S1}' AND jl.account_id='${bankAccountId}'::uuid
          AND j.status='posted' AND j.entry_date<DATE '2040-01-01'
      `));
      const journalId = runPsql(asCaller({ person: "admin" }, `
        SELECT (public.post_school_finance_journal(
          '${S1}','${periodId}'::uuid,'2040-01-10'::date,'Bank reconciliation test deposit','manual',NULL,
          'bank-reconciliation-test-deposit',
          jsonb_build_array(
            jsonb_build_object('accountId','${bankAccountId}','description','Bank deposit','debit',500,'credit',0),
            jsonb_build_object('accountId','${incomeAccountId}','description','Other income','debit',0,'credit',500)
          ))->>'id')
      `));
      const sessionId = runPsql(asCaller({ person: "admin" }, `
        SELECT (public.create_school_finance_reconciliation(
          '${S1}','${bankAccountId}'::uuid,'${periodId}'::uuid,
          '2040-01-01'::date,'2040-12-31'::date,
          ${openingBalance},${openingBalance + 500},'MWK','manual','Integration bank statement'
        )->>'id')
      `));
      const lineId = runPsql(asCaller({ person: "admin" }, `
        SELECT (public.import_school_finance_reconciliation_lines(
          '${S1}','${sessionId}'::uuid,
          jsonb_build_array(jsonb_build_object(
            'transactionDate','2040-01-10','description','Bank deposit',
            'signedAmount',500,'externalReference',null
          ))
        )->'lines'->0->>'id')
      `));
      const failedBatch = runPsql(asCaller({ person: "admin" }, `
        SELECT public.import_school_finance_reconciliation_lines(
          '${S1}','${sessionId}'::uuid,
          jsonb_build_array(
            jsonb_build_object('transactionDate','2040-01-11','description','Should roll back','signedAmount',50,'externalReference','BANK-REC-ROLLBACK'),
            jsonb_build_object('transactionDate','2040-01-12','description','Duplicate reference','signedAmount',25,'externalReference','bank-rec-rollback')
          )
        )
      `), true);
      assert.match(failedBatch, /duplicate key|unique constraint/i);
      const lineCountAfterFailedBatch = runPsql(`
        SELECT count(*)::text FROM public.school_finance_reconciliation_lines
        WHERE school_id='${S1}' AND reconciliation_id='${sessionId}'::uuid
      `);
      assert.equal(lineCountAfterFailedBatch, "1");
      const batchCountAfterFailure = runPsql(`
        SELECT count(*)::text FROM public.school_finance_reconciliation_import_batches
        WHERE school_id='${S1}' AND reconciliation_id='${sessionId}'::uuid
      `);
      assert.equal(batchCountAfterFailure, "1");
      const deniedImport = runPsql(asCaller({ person: "teacher1" }, `
        SELECT public.import_school_finance_reconciliation_lines(
          '${S1}','${sessionId}'::uuid,
          jsonb_build_array(jsonb_build_object(
            'transactionDate','2040-01-13','description','Unauthorized import',
            'signedAmount',10,'externalReference','BANK-REC-UNAUTHORIZED'
          ))
        )
      `), true);
      assert.match(deniedImport, /You do not have permission to import statement lines/);
      const repeatedImport = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT public.import_school_finance_reconciliation_lines(
          '${S1}','${sessionId}'::uuid,
          jsonb_build_array(jsonb_build_object(
            'transactionDate','2040-01-10','description','Bank deposit',
            'signedAmount',500,'externalReference',null
          ))
        )::text
      `)));
      assert.equal(repeatedImport.alreadyImported, true);
      assert.equal(repeatedImport.importedCount, 0);
      const importBatchCount = runPsql(`
        SELECT count(*)::text FROM public.school_finance_reconciliation_import_batches
        WHERE school_id='${S1}' AND reconciliation_id='${sessionId}'::uuid
      `);
      assert.equal(importBatchCount, "1");
      const journalLineId = runPsql(`
        SELECT id FROM public.school_finance_journal_lines
        WHERE school_id='${S1}' AND journal_entry_id='${journalId}'::uuid
          AND account_id='${bankAccountId}'::uuid AND debit=500 AND credit=0
      `);
      const matched = runPsql(asCaller({ person: "admin" }, `
        SELECT (public.match_school_finance_reconciliation_line(
          '${S1}','${sessionId}'::uuid,'${lineId}'::uuid,'${journalLineId}'::uuid
        )->>'matched')
      `));
      assert.equal(matched, "true");

      const completed = JSON.parse(runPsql(asCaller({ person: "admin" }, `
        SELECT public.complete_school_finance_reconciliation('${S1}','${sessionId}'::uuid)::text
      `)));
      assert.equal(completed.status, "completed");
      assert.equal(Number(completed.ledgerMinusStatement), 0);
      const audit = runPsql(`
        SELECT (count(*)=1)::text FROM public.school_finance_reconciliation_events
        WHERE school_id='${S1}' AND reconciliation_id='${sessionId}'::uuid
          AND event_type='completed'
          AND (details->>'ledgerMinusStatement')::numeric=0
      `);
      assert.equal(audit, "true");
      const eventHistory = runPsql(`
        SELECT string_agg(event_type, ',' ORDER BY event_type)
        FROM public.school_finance_reconciliation_events
        WHERE school_id='${S1}' AND reconciliation_id='${sessionId}'::uuid
      `);
      assert.equal(eventHistory, "completed,created,imported,line_added,matched");
      const originalJournalStillPosted = runPsql(`
        SELECT (status='posted')::text FROM public.school_finance_journal_entries
        WHERE school_id='${S1}' AND id='${journalId}'::uuid
      `);
      assert.equal(originalJournalStillPosted, "true");
    });
  });

  // Callers that must be refused for EVERY function because they have no valid active membership in S1.
  const noValidMembership: [string, Person][] = [
    ["revoked membership", "revokedAdmin"],
    ["suspended membership", "suspendedAdmin"],
    ["invited (not yet accepted) membership", "invitedAdmin"],
    ["disabled user account", "disabledUserAdmin"],
    ["authenticated user with no membership at all", "nobody"],
    ["administrator of a different school (S2)", "outsiderS2Admin"],
  ];

  function authenticationAndInactiveCases(call: string, message: RegExp) {
    it("rejects an unauthenticated request (authenticated role without a JWT subject)", () => rejected({ unauthenticated: true }, call, message));
    it("rejects the anon role (no EXECUTE privilege)", () => rejected({ anonRole: true }, call, /permission denied for function/i));
    for (const [label, person] of noValidMembership) {
      it(`rejects ${label}`, () => rejected({ person }, call, message));
    }
    it("rejects an active administrator of a suspended school", () => rejected({ person: "suspendedSchoolAdmin" }, call.replace(S1, S3), message));
  }

  describe("get_school_staff_leave_requests (needs users:manage)", () => {
    const call = `public.get_school_staff_leave_requests('${S1}')`;
    const message = /You do not have permission to review school staff leave requests/;
    authenticationAndInactiveCases(call, message);
    it("rejects members without users:manage (teacher, student, narrowed teacher)", () => {
      for (const person of ["teacher1", "student", "narrowedTeacher"] as Person[]) rejected({ person }, call, message);
    });
    it("rejects an S1 administrator asking for S2's records", () => rejected({ person: "admin" }, `public.get_school_staff_leave_requests('${S2}')`, message));
    it("returns exactly the school's requests to an administrator, and to the owner", () => {
      const expected = sorted(leave(1), leave(2), leave(3), leave(4));
      assert.equal(rows({ person: "admin" }, call, "request_id"), expected);
      assert.equal(rows({ person: "owner" }, call, "request_id"), expected);
    });
    it("never includes another school's requests", () => {
      assert.ok(!rows({ person: "admin" }, call, "request_id").includes(leave(5)));
      assert.equal(rows({ person: "outsiderS2Admin" }, `public.get_school_staff_leave_requests('${S2}')`, "request_id"), leave(5));
    });
  });

  describe("get_my_staff_leave_requests (needs staff:leave:request; returns only the caller's own)", () => {
    const call = `public.get_my_staff_leave_requests('${S1}')`;
    const message = /You do not have permission to view your leave requests/;
    authenticationAndInactiveCases(call, message);
    it("rejects members without staff:leave:request (student, narrowed teacher)", () => {
      for (const person of ["student", "narrowedTeacher"] as Person[]) rejected({ person }, call, message);
    });
    it("returns only teacher one's own requests to teacher one", () => {
      assert.equal(rows({ person: "teacher1" }, call, "request_id"), sorted(leave(1), leave(2)));
    });
    it("returns only teacher two's own request to teacher two", () => {
      assert.equal(rows({ person: "teacher2" }, call, "request_id"), leave(3));
    });
    it("returns only the administrator's own request even though the administrator can review everyone's", () => {
      assert.equal(rows({ person: "admin" }, call, "request_id"), leave(4));
    });
    it("returns nothing for a valid member who has no requests (the owner), never someone else's", () => {
      assert.equal(rows({ person: "owner" }, call, "request_id"), "");
    });
    it("rejects an S1 teacher asking for S2, and S2's administrator sees only their own S2 request", () => {
      rejected({ person: "teacher1" }, `public.get_my_staff_leave_requests('${S2}')`, message);
      assert.equal(rows({ person: "outsiderS2Admin" }, `public.get_my_staff_leave_requests('${S2}')`, "request_id"), leave(5));
      rejected({ person: "outsiderS2Admin" }, call, message);
    });
  });

  describe("get_school_payroll_runs (needs staff:payroll:read)", () => {
    const call = `public.get_school_payroll_runs('${S1}')`;
    const message = /You do not have permission to view payroll records/;
    authenticationAndInactiveCases(call, message);
    it("rejects members without staff:payroll:read (teacher, student, narrowed teacher)", () => {
      for (const person of ["teacher1", "student", "narrowedTeacher"] as Person[]) rejected({ person }, call, message);
    });
    it("rejects an S1 administrator asking for S2's payroll", () => rejected({ person: "admin" }, `public.get_school_payroll_runs('${S2}')`, message));
    it("returns exactly the school's runs to an administrator and the owner", () => {
      const expected = sorted(payroll(1), payroll(2));
      assert.equal(rows({ person: "admin" }, call, "id"), expected);
      assert.equal(rows({ person: "owner" }, call, "id"), expected);
    });
    it("never includes another school's runs", () => {
      assert.ok(!rows({ person: "admin" }, call, "id").includes(payroll(3)));
      assert.equal(rows({ person: "outsiderS2Admin" }, `public.get_school_payroll_runs('${S2}')`, "id"), payroll(3));
    });
  });

  describe("get_school_assessments (needs academics:read)", () => {
    const call = `public.get_school_assessments('${S1}')`;
    const message = /You do not have permission to view school assessments/;
    authenticationAndInactiveCases(call, message);
    it("rejects members without academics:read (student, narrowed teacher)", () => {
      for (const person of ["student", "narrowedTeacher"] as Person[]) rejected({ person }, call, message);
    });
    it("rejects an S1 teacher asking for S2's assessments", () => rejected({ person: "teacher1" }, `public.get_school_assessments('${S2}')`, message));
    it("returns the school's assessments to members with academics:read (administrator, owner, teacher)", () => {
      const expected = sorted(assessment(1), assessment(2));
      for (const person of ["admin", "owner", "teacher1"] as Person[]) assert.equal(rows({ person }, call, "assessment_id"), expected);
    });
    it("never includes another school's assessments, even when S2's year id is passed as a filter", () => {
      assert.ok(!rows({ person: "admin" }, call, "assessment_id").includes(assessment(3)));
      assert.equal(rows({ person: "admin" }, `public.get_school_assessments('${S1}','${year(2)}')`, "assessment_id"), "");
      assert.equal(rows({ person: "outsiderS2Admin" }, `public.get_school_assessments('${S2}')`, "assessment_id"), assessment(3));
    });
    it("honours the academic-year filter within the school", () => {
      assert.equal(rows({ person: "admin" }, `public.get_school_assessments('${S1}','${year(1)}')`, "assessment_id"), sorted(assessment(1), assessment(2)));
    });
  });

  describe("get_school_notices (needs notices:read; drafts and archived only for notices:write)", () => {
    const call = `public.get_school_notices('${S1}')`;
    const message = /You do not have permission to view school notices/;
    authenticationAndInactiveCases(call, message);
    it("rejects members without notices:read (student, narrowed teacher)", () => {
      for (const person of ["student", "narrowedTeacher"] as Person[]) rejected({ person }, call, message);
    });
    it("rejects an S1 administrator asking for S2's notices", () => rejected({ person: "admin" }, `public.get_school_notices('${S2}')`, message));
    it("returns every notice (draft, published, archived) to a member who can write notices", () => {
      const expected = sorted(notice(1), notice(2), notice(3));
      assert.equal(rows({ person: "admin" }, call, "notice_id"), expected);
      assert.equal(rows({ person: "owner" }, call, "notice_id"), expected);
    });
    it("returns only published notices to a read-only member, even when drafts are requested explicitly", () => {
      assert.equal(rows({ person: "teacher1" }, call, "notice_id"), notice(2));
      assert.equal(rows({ person: "teacher1" }, `public.get_school_notices('${S1}','draft')`, "notice_id"), "");
      assert.equal(rows({ person: "teacher1" }, `public.get_school_notices('${S1}','archived')`, "notice_id"), "");
    });
    it("never includes another school's notices", () => {
      assert.ok(!rows({ person: "admin" }, call, "notice_id").includes(notice(4)));
      assert.equal(rows({ person: "outsiderS2Admin" }, `public.get_school_notices('${S2}')`, "notice_id"), notice(4));
    });
  });

  describe("permission narrowing (permissions_override) across all five functions", () => {
    it("a member narrowed to school:read cannot read notices, assessments or own leave, and cannot review leave or payroll", () => {
      rejected({ person: "narrowedTeacher" }, `public.get_school_notices('${S1}')`, /permission/);
      rejected({ person: "narrowedTeacher" }, `public.get_school_assessments('${S1}')`, /permission/);
      rejected({ person: "narrowedTeacher" }, `public.get_my_staff_leave_requests('${S1}')`, /permission/);
      rejected({ person: "narrowedTeacher" }, `public.get_school_staff_leave_requests('${S1}')`, /permission/);
      rejected({ person: "narrowedTeacher" }, `public.get_school_payroll_runs('${S1}')`, /permission/);
    });
  });
});