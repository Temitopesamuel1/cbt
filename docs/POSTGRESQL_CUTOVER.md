# Honeysworld School CBT — PostgreSQL cutover checklist

## Current architecture

Firebase/Firestore remains the existing school-data source during the migration. Supabase PostgreSQL is prepared as the durable backend target. Do not change the production source of truth until a verified migration and rollback plan are complete.

## Supabase Session Pooler settings

Use the Supabase **Session Pooler** values from the project's Connect panel:

- `SQL_HOST`: pooler hostname
- `SQL_PORT`: `5432`
- `SQL_USER`: the pooler username shown by Supabase (typically `postgres.<project-ref>`)
- `SQL_PASSWORD`: database password, stored only as a backend secret
- `SQL_DB_NAME`: `postgres`
- `SQL_SSL`: `true`
- `SQL_POOL_MAX`: `5`
- `PORTAL_SESSION_SECRET`: independently generated random secret, at least 32 bytes

Never use a `VITE_` prefix for database credentials. Never put the database password or session secret in frontend code, Git, screenshots, or chat.

## Apply the baseline schema

After the database credentials are securely configured and a backup/empty-project check has been completed, run `migrations/0001_honeysworld_baseline.sql` against the Supabase database. The script is idempotent and does not drop tables or delete records. It creates the existing Drizzle tables and supporting indexes.

Do not run a destructive schema reset or `drizzle-kit push` against a database containing school records.

## Safe activation sequence

Keep `REQUIRE_DURABLE_STORAGE` unset (or `false`) while the existing Firestore-backed app is still in service. This avoids breaking current logins while PostgreSQL credentials and schema are being prepared. After the PostgreSQL connection and migrated data have been verified, set the backend-only environment variable `REQUIRE_DURABLE_STORAGE=true`, redeploy, and immediately verify `/api/health/storage` and portal logins. This flag makes storage operations fail closed instead of silently using process memory when PostgreSQL is not configured. Do not enable it before PostgreSQL is confirmed reachable.

## Verification before cutover

1. Confirm the backend reports `/api/health/storage` as `configured: true`, `connected: true`, and `durable: true`.
2. Verify row counts and sample IDs for every migrated collection, CA record, term report, and submission.
3. Verify login for one admin, one teacher, and one student.
4. Verify a test exam attempt, submission, score calculation, and individual result retrieval.
5. Compare Firestore source counts with PostgreSQL destination counts. Keep Firestore intact and available for rollback.
6. Only after all checks pass, schedule a controlled cutover.

## Important current limitation

This repository change prepares the connection and schema; it does not migrate live Firestore records, provision a paid compute tier, or configure secrets in the AI Studio deployment. Do not declare the school database migrated until the verification steps above pass.
