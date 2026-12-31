# Supabase migration-history reconciliation

Snapshot checked against the connected EduManager Supabase project on 2026-12-31, using baseline `main` commit `4f472896` before this PR's four new forward migrations. The four new forward migrations in this PR are expected to remain pending until separately reviewed and applied. This branch also restores the source file for the already-applied database migration `20261230141813_restrict_payroll_period_readiness_rpc`.

## Result

The counts in the table are the baseline `main` snapshot. Branch reconciliation status: the 16 filename aliases have been normalized; the source file for `20261230141813` has been restored; eight database-only migrations remain unresolved; the repository-only financial-period migration remains pending; and four new forward migrations have been added.

| Check | Count |
|---|---:|
| Applied migration records in the database | 145 |
| SQL migration files in this repository | 137 |
| Exact version-and-name matches | 120 |
| Same logical name, different version timestamp | 16 |
| Database-only migration records with no repository file | 9 |
| Repository migration files not recorded as applied | 1 |

The 16 timestamp differences below shared the same migration slug. In this branch, their filenames have been normalized to the exact applied database version/name pairs using the existing file blobs; **the SQL contents were not changed**. This resolves the filename aliases and three duplicate timestamp-prefix groups, but it does not prove the contents are byte-for-byte identical to the original SQL that was applied.

## Version aliases normalized in this branch

| Applied database migration (current branch filename) | Previous main-branch filename |
|---|---|
| `20261224170246_manual_mobile_money_methods` | `20261224190000_manual_mobile_money_methods.sql` |
| `20261224182909_paychangu_subscription_checkout` | `20261224220000_paychangu_subscription_checkout.sql` |
| `20261224182921_activate_price_tiers_and_seed_catalogue` | `20261224223000_activate_price_tiers_and_seed_catalogue.sql` |
| `20261224192137_configurable_subscription_durations_and_student_count` | `20261224230000_configurable_subscription_durations_and_student_count.sql` |
| `20261224193606_subscription_grace_read_only_access` | `20261224210000_subscription_grace_read_only_access.sql` |
| `20261224193707_subscription_entitlement_key_aliases` | `20261224200000_subscription_entitlement_key_aliases.sql` |
| `20261224194202_enforce_subscription_in_database_permissions` | `20261224200000_enforce_subscription_in_database_permissions.sql` |
| `20261224194647_subscription_access_notice_data` | `20261224220000_subscription_access_notice_data.sql` |
| `20261224195008_runtime_role_subscription_enforcement` | `20261224230000_runtime_role_subscription_enforcement.sql` |
| `20261224203517_schedule_subscription_plan_changes` | `20261225000000_schedule_subscription_plan_changes.sql` |
| `20261224204757_student_transfer_final_identifier_and_workspace_refresh` | `20261224204128_student_transfer_final_identifier_and_workspace_refresh.sql` |
| `20261230141729_payroll_finance_ledger_integration` | `20261230135135_payroll_finance_ledger_integration.sql` |
| `20261230161640_school_paychangu_connect_foundation` | `20261230170000_school_paychangu_connect_foundation.sql` |
| `20261230161649_school_paychangu_fee_checkout` | `20261230173000_school_paychangu_fee_checkout.sql` |
| `20261230172404_paychangu_available_to_all_school_plans` | `20261230180000_paychangu_available_to_all_school_plans.sql` |
| `20261230212659_parent_portal_fee_payments` | `20261230190000_parent_portal_fee_payments.sql` |

## Duplicate version prefixes

The baseline repository also had three duplicate timestamp prefixes (`20261224200000`, `20261224220000`, and `20261224230000`). The filename normalization in this branch removes those collisions by restoring the exact version numbers recorded in the connected database. No migration SQL content was changed during the rename.

## Database-only migrations

These eight applied migration records still have no matching SQL file in this repository:

- `20261224212534_basic_manual_finance_entitlement`
- `20261224212723_normalize_manual_finance_entitlement_key`
- `20261224212839_fix_manual_invoice_number_generation`
- `20261224212941_protect_full_finance_rpc_actions`
- `20261224213000_restrict_advanced_finance_reporting_rpc`
- `20261224213020_lock_full_finance_subscription_helper`
- `20261226111109_fix_fee_package_id_ambiguity`
- `20261226111853_expand_fee_categories`

The database migration ledger stores names and versions, not the original SQL bodies. These eight remaining changes must be reconstructed from reviewed source/history or an authoritative schema diff and committed as their original migration files before a clean environment can be considered reproducible. Do not create empty placeholder migrations: they would make fresh installs silently miss real schema changes.

## Repository-only migration

`20261228120000_financial_period_close_readiness_guards.sql` is present in the repository but absent from the connected database migration ledger.

This file is still absent from the connected database migration ledger, but this branch updates its readiness function to include `pendingPayrollRuns`, matching the connected database. It retains the four-argument close function. The source for the already-applied `20261230141813_restrict_payroll_period_readiness_rpc` migration has been restored from the live function and trigger definitions.

The connected database currently exposes only the old two-argument `close_school_financial_period(uuid,uuid)` function, while the application calls the four-argument signature. The new forward migration `20261231140000_financial_period_close_rpc_contract.sql` replaces the old signature, checks outstanding payroll and other ledger blockers, and preserves both the period event and audit trails. The existing payroll close trigger remains as defence in depth.

Do not run `supabase db push` until the remaining eight database-only migrations are reconstructed and reviewed.

## Safe next steps

1. Recover the original SQL for the eight remaining database-only migrations from version control, deployment artifacts or an authoritative schema diff.
2. Compare the 16 version aliases' SQL contents against their applied counterparts and record the verified mapping.
3. Verify the updated repository-only financial-period migration and the new four-argument close RPC against the connected database contract.
4. Run a full migration dry-run against a disposable database, then compare schema, functions, triggers, grants and RLS policies with the connected project.
5. Only then consider applying migrations to the connected project, with explicit approval.

No production migration was applied as part of this reconciliation.
