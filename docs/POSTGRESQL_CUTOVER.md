# Honeysworld School CBT — PostgreSQL readiness and cutover

## Current repository status

The application now contains PostgreSQL-backed API paths for portal entities, CA records, term reports, exam questions, and exam attempts. The backend also exposes an authenticated Server-Sent Events endpoint for cross-device refresh notifications.

This does **not** prove that the live Firestore dataset has been fully migrated or that every school feature is exclusively PostgreSQL-backed. Firestore remains in the application for compatibility, background mirroring, selected fallback paths, and legacy listeners. Browser storage is still used as a cache/offline staging area. Do not treat a browser cache or a successful build as proof that a school record is durably saved.

## Supabase Session Pooler settings

Use the Supabase **Session Pooler** values from the project's Connect panel:

- `SQL_HOST`: pooler hostname
- `SQL_PORT`: `5432`
- `SQL_USER`: pooler username shown by Supabase
- `SQL_PASSWORD`: database password, stored only as a backend secret
- `SQL_DB_NAME`: `postgres`
- `SQL_SSL`: `true`
- `SQL_POOL_MAX`: `5`
- `PORTAL_SESSION_SECRET`: independently generated random secret, at least 32 bytes

Never use a `VITE_` prefix for database credentials. Never put the database password or session secret in frontend code, Git, screenshots, or chat.

## Baseline schema

The idempotent `migrations/0001_honeysworld_baseline.sql` creates the Drizzle tables currently defined in `src/db/schema.ts`: users, CA records, term reports, portal entities, exam questions, and exam attempts, plus indexes. It does not copy Firestore records and does not delete existing rows.

Before running it against a non-empty database, take an export/backup and inspect existing table names and row counts. Do not run a destructive reset or `drizzle-kit push` against school data.

## PostgreSQL-first write confirmation

All write paths that use the shared `assertSqlPrimaryWriteSuccess` guard now require a confirmed PostgreSQL save before returning success. A Firestore mirror or browser cache is never accepted as proof that the authoritative school record was saved. When PostgreSQL fails, the operation returns an explicit error for the user to retry. Any compatibility copy that may have been written to Firestore is identified as non-authoritative.

This intentionally favours data integrity over offline write availability: users must reconnect and retry rather than being told that an offline or Firestore-only change was safely saved to the school database.

## Required migration and verification

1. Export/backup all source Firestore collections and preserve the original Firestore data.
2. Migrate in bounded, restartable batches using stable document IDs; do not rely on localStorage snapshots as the migration source.
3. Reconcile source and destination counts for every collection, including students, staff/admins, classes, subjects, exams, questions, submissions, attempts, CA records, term reports, attendance, timetables, fees, verification records, audit logs, lessons, and chat where retained.
4. Compare representative document IDs and important fields, including credentials and historical marks. Do not log or expose passwords.
5. Verify `/api/health/storage` reports configured, connected, schemaReady, and durable as true, with no missing required tables.
6. Test admin, teacher, and student login from separate devices/browsers.
7. Test exam question loading, attempt autosave/resume, submission, score calculation, CA entry, term report generation, attendance, fees, and individual result retrieval.
8. Confirm the SSE stream connects and a change on one device causes the other device to refresh from PostgreSQL.
9. Test a database outage: writes must show a clear failure and must not be reported as saved merely because a browser cache or Firestore mirror accepted them.
10. Keep Firestore intact as a rollback copy until all checks pass and a controlled cutover is approved.

## Durable-storage activation

Keep `REQUIRE_DURABLE_STORAGE` unset (or `false`) until credentials, schema, migration, and cross-device tests are verified. Only then enable `REQUIRE_DURABLE_STORAGE=true` in the backend environment and redeploy. Immediately recheck the storage health endpoint and all portal roles.

## Known engineering limitations to close before declaring completion

- The presence of PostgreSQL routes and tables does not establish that every frontend read/write path uses them as the authoritative path.
- Firestore mirroring and compatibility/fallback code remain; audit each write path to ensure SQL commit succeeds before displaying a saved confirmation.
- Local/session storage is acceptable for short-lived tokens and cache, but never as the only copy of authoritative school records.
- The in-process SSE broadcaster is suitable for a single backend process. If the deployment runs multiple backend instances, use a shared PostgreSQL notification mechanism or another shared event bus so clients connected to different instances receive updates.
- Supabase Free has service limits and is not a substitute for independent backups. Schedule regular encrypted exports and test restoration.

A green CI build confirms compilation only. It does not confirm live database connectivity, migrated data completeness, or production readiness.
