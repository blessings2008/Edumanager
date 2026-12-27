# Payroll double-entry accounting — implementation design

Status: design proposal only. No production schema or data was changed while preparing this document.

## Verified current state

- The live EduManager Supabase project already has the `disable_automatic_tax_withholding` migration applied.
- The current `create_school_payroll_run` function writes zero to the legacy `taxable_pay` and `paye` snapshot fields. It calculates net pay as gross pay less school-defined employee deductions.
- The private Malawi PAYE calculator and `public.payroll_statutory_rules` table are absent from the live database. The older PAYE columns remain for historical compatibility.
- The double-entry ledger foundation is present, including `school_financial_periods`, `school_chart_of_accounts`, journal entries/lines, and the idempotent `post_school_finance_journal` RPC.
- The live chart of accounts currently seeds Staff Salaries (5000), Accrued Payroll (2100), and Statutory Deductions Payable (2300). It does not yet seed separate generic employee-deduction or employer-contribution accounts.
- There are currently no payroll runs and no financial periods in the connected database. Therefore no payroll posting can yet be exercised against a real period.

## Accounting treatment

The payroll accrual must be generated once per approved payroll run, not when a draft is created.

For a payroll run with:
- gross pay = basic salary + allowances;
- employee deductions = school-defined deductions only;
- employer contributions = additional employer cost;
- net pay = gross pay - employee deductions;

the accrual journal should be:

| Account | Debit | Credit |
|---|---:|---:|
| Staff Salaries expense | Gross pay | — |
| Employer Contributions expense | Employer contributions | — |
| Accrued Payroll liability | — | Net pay |
| Employee Deductions Payable liability | — | Employee deductions |
| Employer Contributions Payable liability | — | Employer contributions |

The journal balances because gross pay equals net pay plus employee deductions. Employer contributions are an additional expense and liability, not a deduction from employee net pay.

Do not route every employee deduction to Statutory Deductions Payable. Deductions can include advances, loan repayments, savings, or other school-defined items. Keep a generic Employee Deductions Payable control account unless and until item-level liability mapping is implemented.

## Workflow and controls

1. Draft payroll remains outside the ledger.
2. An authorised independent approver approves the payroll run.
3. A separate, explicit **Post to Ledger** action requires both payroll approval authority and finance-write authority. It selects the open financial period covering the payroll period end and posts one idempotent `source_type='payroll'` journal with `source_id=payroll_run_id`.
4. The payroll run stores the resulting journal ID and posting timestamp. Repeated clicks return the existing journal rather than duplicating it.
5. Marking payroll paid remains a separate action. It records evidence/reference only; it must not claim to initiate a bank transfer.
6. Recording actual payroll disbursement is a separate cash/bank journal: debit Accrued Payroll, credit the selected bank/cash account. The amount must be supported by the payment record/reference.
7. Remitting employee deductions and employer contributions is a separate journal: debit the corresponding payable liability and credit bank/cash. It must not be conflated with payroll payment.
8. Posted payroll journals are immutable. Corrections use a reversal and a corrected payroll run/journal; do not edit posted lines.

## Required schema additions

- Add system accounts for Employee Deductions Payable, Employer Contributions Payable, and Employer Contributions Expense.
- Add nullable ledger journal reference and posting timestamp to payroll runs, with a school-scoped foreign key and uniqueness protection so one run cannot be posted twice.
- Ensure account seeding is additive and idempotent for existing schools as well as new schools.
- Keep historical payroll records and legacy PAYE values untouched.

## Required safeguards

- Enforce school scoping for payroll run, financial period, accounts, and journal.
- Require the financial period to be open and to contain the payroll posting date.
- Reject posting unless the run is approved and not void.
- Require separate payroll approver and finance poster identities where maker-checker is enabled.
- Check that journal totals match the payroll snapshot totals to the cent.
- Use a stable idempotency key derived from school ID and payroll run ID.
- Do not auto-create financial periods or silently post into a different period.
- Do not call external payment providers or initiate transfers from this workflow.

## Acceptance tests before migration approval

- Account seeding creates the three new accounts for an existing school and is safe to run repeatedly.
- A new school receives the same accounts from the school-insert trigger.
- A balanced payroll run posts the expected five lines and correct totals.
- Zero deductions and zero employer contributions produce a valid balanced two-line journal.
- Repeating the post action returns the same journal ID and does not create another entry.
- Draft, void, already-posted, out-of-period, closed-period, and cross-school requests are rejected.
- A user missing either required permission cannot post.
- The payroll creator cannot approve their own run; the payroll approver cannot bypass the finance posting permission.
- Posting failures leave both payroll and journal state unchanged.
- Mark-paid does not create a cash/bank journal or initiate a transfer.
- A separate payment journal reduces Accrued Payroll and the selected cash/bank account correctly.
- Historical PAYE snapshots remain visible and unchanged; new payroll runs continue to have zero automatic PAYE.

## Current blocker

The connected database has no financial periods or payroll runs yet, and the Supabase CLI is unavailable in the working environment. The next implementation step is to build and test the migration locally (or in a disposable database) before applying it. Do not apply this proposal directly to production.
