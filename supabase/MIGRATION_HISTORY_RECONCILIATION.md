# Supabase migration-history reconciliation

Snapshot checked against the connected EduManager Supabase project on 2026-12-31.

## Current result

- The connected database has **152 applied migration records**.
- The branch contains **144 SQL migration files**.
- The original eight database-only migration records still do not have their original SQL bodies in Git history.
- Their final verified effects have now been restored in one forward recovery migration, `20261231055359_recover_untracked_finance_schema_changes.sql`.
- The previously repository-only financial-period migration and the four audit-fix migrations have all been applied to the connected database. Their source filenames have been normalized to the exact versions recorded by Supabase.
- A further security migration revokes direct RPC execution from two trigger-only SECURITY DEFINER functions; both remain attached to their existing triggers.
- The source for already-applied migration `20261230141813_restrict_payroll_period_readiness_rpc` remains restored in the repository.
- No migration remains repository-only or pending in the connected database.

## Reconciled history

Baseline before this work:

| Check | Count |
|---|---:|
| Applied migration records | 145 |
| SQL migration files | 137 |
| Exact version/name matches | 120 |
| Same logical name, different version timestamp | 16 |
| Database-only records with no source file | 9 |
| Repository-only files | 1 |

The 16 timestamp aliases were normalized to the exact applied database version/name pairs without changing their SQL contents. This removes three duplicate timestamp-prefix groups. Filename parity does not prove byte-for-byte parity of the SQL bodies.

The already-applied source for `20261230141813_restrict_payroll_period_readiness_rpc` was reconstructed from the connected database's current function and trigger definitions.

## Eight historical database-only records

These original records still have no recoverable historical SQL body:

- `20261224212534_basic_manual_finance_entitlement`
- `20261224212723_normalize_manual_finance_entitlement_key`
- `20261224212839_fix_manual_invoice_number_generation`
- `20261224212941_protect_full_finance_rpc_actions`
- `20261224213000_restrict_advanced_finance_reporting_rpc`
- `20261224213020_lock_full_finance_subscription_helper`
- `20261226111109_fix_fee_package_id_ambiguity`
- `20261226111853_expand_fee_categories`

The migration ledger records only versions and names, not SQL bodies. GitHub file-path history and the available branches/PRs did not contain these original SQL files.

### Forward recovery snapshot

To make the final schema reproducible without pretending the original SQL was recovered, `20261231055359_recover_untracked_finance_schema_changes.sql` was built from the verified live database definitions and current data contract. It restores:

- The canonical `finance_manual_recording` entitlement on active Basic, Standard, Premium and Premium Trial plan versions, while removing the old entitlement aliases.
- The private full-finance subscription helper and its restricted execution grants.
- The verified full-finance checks on fee adjustment, fee reversal and fee-collection reporting RPCs.
- The verified random invoice-number generation function.
- The current class fee package function, including the corrected category handling.
- The expanded default fee categories, inserted idempotently for schools with an active owner.

This is a final-state recovery migration, not the original historical SQL. It is deliberately placed after the repository's existing migration chain. It was applied successfully to the connected project; a follow-up query confirmed all 19 active plan versions carry the canonical manual-finance entitlement, both current schools have all nine expanded categories, and the finance RPC definitions/grants remain in place.

## Applied forward migrations

The following seven migrations were successfully applied to the connected Supabase project and their filenames now match the versions in the database ledger:

- `20261231055145_financial_period_close_readiness_guards`
- `20261231055152_teacher_class_assignment_security`
- `20261231055158_teacher_academic_scope_guards`
- `20261231055202_student_import_idempotency`
- `20261231055207_financial_period_close_rpc_contract`
- `20261231055359_recover_untracked_finance_schema_changes`
- `20261231055524_revoke_trigger_function_rpc_execution`

Verification confirmed:

- `school_class_teacher_assignments` exists.
- `student_import_row_receipts` exists.
- The four-argument `close_school_financial_period` RPC exists exactly once.
- The obsolete two-argument close RPC is absent.
- The payroll readiness count remains included.
- All seven migration records appear in the connected Supabase migration ledger.

## Remaining caveats

- The 16 renamed historical SQL files have not been proven byte-for-byte identical to the original applied SQL.
- Supabase's security advisor still reports a broad set of SECURITY DEFINER RPCs executable by authenticated users. These are app-facing RPCs and require a separate function-by-function authorization review; indiscriminately revoking them would break legitimate application flows.
- The advisor also flags RLS-disabled tables in the private schema. A direct grants check found no anon or authenticated table privileges on those private tables; only service_role has direct table grants. RLS was not enabled blindly because doing so without deliberate policies could break trusted internal access.
- The eight original historical SQL bodies remain unavailable; the final-state recovery migration is the reproducibility workaround.
- GitHub Actions run [52912385729](https://github.com/blessings2008/Edumanager/actions/runs/52912385729) passed the full test suite, type-check and build on the reconciled branch.
- Parent Portal and PayChangu real-account/browser end-to-end journeys still require live verification.
- No school data was intentionally changed by the recovery snapshot; the plan entitlement and category inserts were idempotent and matched the already-present live state.

## 2027-01-02 migration-history refresh

A fresh comparison against the connected project found 167 applied migration records and 159 SQL migration files on the repository's main branch.

- 145 file versions match the database ledger exactly.
- 14 files have the same migration name as an applied database record, but a different numeric version.
- Eight historical database-only records remain without their original SQL bodies. Their verified final-state effects are already represented by the forward recovery migration documented above.
- No migration file has a name absent from the database ledger.

Draft PR #285 renames the 14 timestamp-mismatched files to their existing applied database versions. The SQL contents are unchanged. This is a source-control alignment only; it does not modify the database migration ledger or apply any SQL.

The eight historical records are not recreated or marked as new migrations. Their original SQL bodies remain unavailable, and the forward recovery migration remains the reproducibility mechanism.
