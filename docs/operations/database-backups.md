# EduManager database backups

EduManager's Supabase project is on the Free plan, so this workflow creates an independent logical database dump.

## What the backup contains

The workflow exports:
- Custom database roles.
- Application schema, including the `public`, `private`, and `private_rpc` schemas.
- Application table data.

Supabase CLI excludes Supabase-managed schema definitions such as `auth` and `storage`, as well as extension-managed schemas. Supabase's restore guide documents that the data-only dump includes Auth user data such as password hashes, MFA factor secrets and active refresh tokens. The workflow does not export Vault secrets or the bytes of files stored in Supabase Storage. Verify each decrypted archive contains the expected Auth data before relying on it; this is a logical database backup, not a complete Supabase project image.

## One-time setup

The repository is public, so the backup artifact is encrypted before it is uploaded. Anyone who can see the artifact sees ciphertext, not the SQL dump. The private decryption key must never be committed to this repository or added to GitHub.

1. Install age on a trusted device.
2. Generate a key pair:
   ```bash
   age-keygen -o edumanager-backup-key.txt
   ```
3. Keep `edumanager-backup-key.txt` offline in a safe place. Do not upload it to GitHub.
4. Copy the public recipient printed by `age-keygen` (the value beginning with `age1`).
5. In GitHub, open **Settings → Secrets and variables → Actions**:
   - Add repository **variable** `SUPABASE_BACKUP_AGE_RECIPIENT` with the public age recipient.
   - Add repository **secret** `SUPABASE_DB_URL` with the database connection string. Use SSL and the Supabase Session Pooler connection if the runner cannot reach the direct IPv6 database endpoint. Percent-encode special characters in the username/password before putting the URL in the secret. Never put the password in the workflow file.
6. Open **Actions → Encrypted Supabase database backup → Run workflow** for the first backup.

The scheduled workflow runs daily at 03:15 UTC (05:15 Malawi time). Each encrypted artifact is retained for 30 days.

**Keep the schedule active:** GitHub automatically disables scheduled workflows in public repositories after 60 days without repository activity. If the repository has been quiet, check the Actions page and re-enable the schedule; do not assume daily backups are still running. The manual **Run workflow** action remains available while the workflow is enabled.

**Important coverage limitation:** The documented data-only dump includes Auth account data, but the CLI does not dump the managed Auth/Storage schema definitions, Vault secrets or Storage file bytes. A new target project must already have compatible Supabase-managed schemas. Storage file objects need a separate export/restore path. This workflow protects the application's custom database schemas and data plus the documented Auth data, but it is not a complete Supabase project image. Complete a restore drill before relying on it.

## Verify and decrypt a backup

Download the encrypted artifact from the workflow run, then verify and decrypt it on the trusted device holding the private key:

```bash
sha256sum -c edumanager-db-backup.tar.gz.age.sha256
age --decrypt --identity edumanager-backup-key.txt \
  --output edumanager-db-backup.tar.gz \
  edumanager-db-backup.tar.gz.age
mkdir edumanager-db-backup
tar -xzf edumanager-db-backup.tar.gz -C edumanager-db-backup
```

The archive should contain `roles.sql`, `schema.sql`, and `data.sql`. Keep the decrypted files private and delete them securely after verification.

## Restore warning

Do not restore over the live database as a test. Restore into a separate disposable Supabase project first, with required extensions enabled. Supabase notes that a new project's default privileges can be broader than the privileges in a dump. Before restoring, review and apply the required default-privilege revocations for tables, functions and sequences (at minimum for `anon` and `authenticated` in `public`):

```sql
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
```

Repeat the review before later restores into the same target database. A successful dump is not proof of a successful restore.

A restore drill is still required before relying on this as the recovery plan. Also keep periodic encrypted copies outside GitHub; the 30-day Actions artifact is not the only copy that should exist.
