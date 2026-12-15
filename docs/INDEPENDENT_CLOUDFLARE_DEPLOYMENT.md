# Independent deployment — Cloudflare Workers + Supabase PostgreSQL

This deployment runs independently of Google AI Studio. The existing React/Vite frontend and Express API are retained; Cloudflare Workers runs the Express server using its Node.js compatibility layer, Workers Static Assets serves the built frontend, and Hyperdrive connects to the existing Supabase PostgreSQL database.

## Data safety rules

- Do not create a replacement database.
- Do not change or reset the existing Supabase project.
- Do not run a destructive migration, truncate tables, or import the Firestore backup over existing records.
- Keep the Firestore export and all existing PostgreSQL rows untouched until a separate reconciliation proves every required record is present.
- Never add database credentials, Firebase service-account keys, or portal signing secrets to GitHub source files.

## One-time Cloudflare setup

1. Create/sign in to a Cloudflare account.
2. Open **Workers & Pages → Hyperdrive** and create a Hyperdrive configuration.
3. Use the existing Supabase PostgreSQL **Session Pooler** connection string. The Supabase database remains the same database; Hyperdrive is only the managed connection layer.
4. Keep the connection string private. Do not paste it into GitHub files or ChatGPT.
5. Copy the Hyperdrive configuration ID.
6. In the GitHub repository, open **Settings → Secrets and variables → Actions** and add:
   - `CLOUDFLARE_API_TOKEN`: a Cloudflare API token with permission to deploy Workers and manage/read the required Worker resources.
   - `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account ID.
   - `HYPERDRIVE_ID`: the Hyperdrive configuration ID from step 5.
7. Create a Cloudflare API token with the minimum required permissions. Do not use the global API key.

## Deploy

After the three GitHub Actions secrets are saved, open **Actions → Deploy Honey's World portal to Cloudflare Workers → Run workflow**. The workflow type-checks the project, builds the app, validates the Worker bundle, and deploys it. The Worker will use the Hyperdrive binding configured above.

The first deploy will use the Cloudflare-provided `workers.dev` hostname. A custom school domain can be attached in the Cloudflare dashboard after the Worker is healthy.

## Database schema

The existing idempotent baseline SQL is `migrations/0001_honeysworld_baseline.sql`. Before running it against the current Supabase database, take a fresh export and inspect current table names and row counts. The migration uses `CREATE TABLE IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS`; it does not copy Firestore data and does not delete rows. Run it through the Supabase SQL editor only if the required tables are actually missing.

## Encrypted PostgreSQL backups

The repository includes a daily encrypted export workflow at `.github/workflows/backup-postgres-encrypted.yml`. Supabase Free does not provide automatic database backups, so configure this before any live use.

1. Generate an age key pair on a trusted computer and keep the private key offline:
   `age-keygen -o honeysworld-backup-key.txt`
2. Copy only the public `age1...` recipient printed by the command into the GitHub Actions secret `BACKUP_AGE_PUBLIC_KEY`.
3. Add `SUPABASE_DATABASE_URL` as a GitHub Actions secret. Use the existing Supabase Session Pooler connection string. Never commit it.
4. Run **Actions → Encrypted daily PostgreSQL backup → Run workflow** once and confirm that an encrypted backup artifact is created.
5. Keep the private key separate from GitHub. To restore, download an artifact, decrypt it with the private key, then restore into a separate test database first. Never test a restore over the live school database.

Artifacts are encrypted before upload and retained for 90 days. Download and archive them to an additional secure location periodically; GitHub artifact retention is not permanent backup storage.

## Production verification (mandatory)

After deployment, test these endpoints:

- `/healthz` must return HTTP 200.
- `/api/health/storage` must return HTTP 200 with `ok`, `connected`, `schemaReady`, and `durable` all true.
- Test admin, teacher, and student login.
- Have a teacher save a harmless test score in a designated test record, sign out, sign back in, and confirm the same value is read from PostgreSQL.
- Confirm a student can retrieve the intended result and print the individual result slip.
- Verify that the historical record counts and representative score values match the pre-cutover backup.

Do not direct real school users to the new hostname until these checks pass. Keep the existing portal and database untouched during the parallel test.

## Important runtime note

The current application uses an in-process Server-Sent Events broadcaster. That is not a cross-isolate event bus in a horizontally scaled serverless runtime. PostgreSQL remains the durable source of truth, but live cross-device notifications must be verified; if they do not reach users across Worker isolates, replace the in-process broadcaster with a shared realtime channel before depending on instant updates. A failed database write must never be shown as saved.

## Free-tier limits — important for a school portal

This route can be started without a payment card, but the free tiers are not a university-grade availability guarantee:

- Cloudflare Workers Free currently allows 100,000 requests per day and only 10 ms of CPU time per request. Authentication, large roster processing, or score-batch operations can exceed that CPU allowance. Hyperdrive Free is limited to 100,000 SQL statements per day.
- Supabase Free currently provides 500 MB of database storage, can pause a project after a week of low activity, and does not include automatic database backups.
- A successful deployment does not remove those provider limits. The school must keep independent encrypted database exports and test restoration.

Therefore, use the free deployment as an independent pilot and complete real load tests before using it for live examinations or official results. A school-critical production service with predictable uptime, automatic backups, and room for heavy concurrent use requires a funded hosting/database tier. I will not describe the free tier as a guaranteed high-availability university system.
