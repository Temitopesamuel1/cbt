# Honeysworld PostgreSQL backup and restore (Windows, free tools)

These scripts create PostgreSQL custom-format backups directly from Supabase. They do not use Firestore and do not upload school records to GitHub.

## Requirements
- Windows PowerShell 5.1 or later.
- PostgreSQL client tools (pg_dump and pg_restore) installed and available on PATH.
- A private backup destination with sufficient free space. Prefer a folder synchronised by a private Google Drive/OneDrive account or an external drive.
- The Windows computer must be powered on and connected when the scheduled backup runs.

## One-time setup
From the repository folder, run:

    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\backup-postgres.ps1 -Configure

Enter the Supabase pooler host, port (5432), database (postgres), username, and private backup folder. Enter the database password in the secure credential prompt. Windows DPAPI encrypts the saved credential for the current Windows user; do not run the scheduled task under a different Windows account.

## Run a backup

    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\backup-postgres.ps1 -Backup

The script creates a timestamped custom-format dump, verifies that pg_restore can read the archive, writes a SHA-256 manifest, and retains the latest 30 dump files.

Register the daily 7:00 PM task by running:

    powershell -NoProfile -ExecutionPolicy Bypass -File .\\scripts\\backup-postgres.ps1 -Schedule

The task runs only while this Windows user is logged in. Keep the PC powered on and connected. Configure a retry on failure in Task Scheduler if desired.

## Restore test (never target production)
1. Create a separate empty test database first (for example honeysworld_restore_test).
2. Run:

    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\restore-postgres.ps1 -BackupFile "D:\Backups\honeysworld-postgres-YYYYMMDD-HHMMSS.dump" -TargetDatabase "honeysworld_restore_test"

3. Type RESTORE when prompted.
4. Verify table counts and key student, CA and report records in the test database.

The restore script refuses to target the configured production database and never drops the target.

## Important limitations
- A backup is not automatic failover. If Supabase is unavailable, the portal may be unavailable until Supabase recovers or a separately provisioned database is restored.
- A backup stored only on this PC does not protect against PC or disk failure. Use a private synced cloud folder or separate physical drive and verify that synchronisation completed.
- These scripts are committed but must still be configured and run in the school's environment. Do not call the backup system operational until an actual backup and restore test pass.
