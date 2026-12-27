# Payroll accrual posting — test cases

Status: acceptance-test specification for the proposed SQL in `docs/payroll-double-entry-posting-proposed.sql`. These tests have not been executed. Run only against a disposable database after the SQL is converted into a proper Supabase migration.

## Fixture

Create two schools, each with:
- A payroll run containing at least two staff snapshots.
- An open financial period that contains the payroll period end.
- The standard system chart of accounts.
- Three distinct active users: payroll preparer, payroll approver, and finance poster.
- A fourth user without finance posting permission.
- A second school with unrelated accounts and a financial period.

Use a base case:
- Gross salary: MWK 1,000,000.00
- Employee deductions: MWK 50,000.00
- Net payroll: MWK 950,000.00
- Employer contributions: MWK 100,000.00

Expected accrual journal:
- Debit Staff Salaries: 1,000,000.00
- Debit Employer Contributions Expense: 100,000.00
- Credit Accrued Payroll: 950,000.00
- Credit Employee Deductions Payable: 50,000.00
- Credit Employer Contributions Payable: 100,000.00
- Total debit and credit: MWK 1,100,000.00

## Positive cases

1. **Base accrual:** Approved payroll posts exactly five balanced lines.
2. **No employee deductions:** Deductions are zero; the zero-value liability line is omitted and the journal still balances.
3. **No employer contributions:** Employer contributions are zero; both employer accounts are omitted and the journal still balances.
4. **No deductions or contributions:** A two-line salary expense/payroll liability journal is posted.
5. **Repeat request:** Repeating the RPC returns the same journal ID and creates no second journal.
6. **Retry after successful posting:** The payroll row's journal reference and timestamp remain unchanged.
7. **Paid before accrual:** A previously approved and marked-paid run can still receive its accrual journal; the action must not initiate a cash transfer.
8. **Multi-school isolation:** Accounts and period are resolved only inside the supplied school.

## Negative cases

1. Draft or void payroll cannot post.
2. A caller without `finance:write` cannot post.
3. A caller without `finance:approve` cannot post.
4. Payroll creator cannot post.
5. Payroll approver cannot post; finance poster must be a third authorised user.
6. Missing, inactive, or non-posting control account stops the operation.
7. Missing or closed financial period stops the operation.
8. A period that does not contain payroll period end stops the operation.
9. Header totals that differ from line snapshots stop the operation.
10. Gross pay that does not equal net pay plus employee deductions stops the operation.
11. Negative deductions, employer contributions, or net pay stop the operation.
12. Cross-school payroll IDs, period IDs, or account IDs cannot be used.
13. Existing payroll journal link with missing journal record is treated as an integrity error.
14. Account-code collision during seed is rejected without overwriting the school's existing account.
15. Failure inside journal posting leaves the payroll ledger reference unset and creates no partial journal.

## Concurrency

Run two simultaneous post requests for the same payroll run. The payroll row lock and journal idempotency key must result in one journal entry and one payroll ledger reference. Both callers may receive the same journal ID, but no duplicate entry may exist.

## Regression

- Draft creation does not post to the ledger.
- Payroll approval does not automatically post to the ledger.
- Mark-paid continues to record only the payment reference and actor/time.
- Historical PAYE values and payslips remain unchanged.
- New payroll calculations continue to set PAYE to zero.
- Existing finance journal posting, reversals, trial balance, and period close workflows remain unaffected.
