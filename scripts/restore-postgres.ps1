param(
  [Parameter(Mandatory=$true)][string]$BackupFile,
  [Parameter(Mandatory=$true)][string]$TargetDatabase
)
$ErrorActionPreference = 'Stop'
$AppDir = Join-Path $env:APPDATA 'Honeysworld'
$ConfigPath = Join-Path $AppDir 'postgres-backup.json'
$CredentialPath = Join-Path $AppDir 'postgres-credential.xml'
if (!(Test-Path $ConfigPath) -or !(Test-Path $CredentialPath)) { throw 'Run scripts/backup-postgres.ps1 -Configure first.' }
if (!(Test-Path $BackupFile)) { throw "Backup file not found: $BackupFile" }
if (!(Get-Command pg_restore -ErrorAction SilentlyContinue)) { throw 'pg_restore is not installed or not on PATH.' }
$cfg = Get-Content -Raw $ConfigPath | ConvertFrom-Json
if ($TargetDatabase.Trim() -eq $cfg.Database.Trim()) { throw 'SAFETY STOP: restore target must be a separate test database, never production.' }
$manifestPath = "$BackupFile.manifest.json"
if (Test-Path $manifestPath) {
  $manifest = Get-Content -Raw $manifestPath | ConvertFrom-Json
  $actualHash = (Get-FileHash -Algorithm SHA256 $BackupFile).Hash
  if ($actualHash -ne $manifest.sha256) { throw 'Backup SHA-256 mismatch. Restore cancelled.' }
}
$credential = Import-Clixml -Path $CredentialPath
$env:PGPASSWORD = $credential.GetNetworkCredential().Password
try {
  & pg_restore --list $BackupFile | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Backup archive is invalid.' }
  Write-Host "Restore target: $TargetDatabase on $($cfg.Host). The target must already exist and be empty."
  Write-Host 'This script will not drop or overwrite a database.'
  $confirm = Read-Host 'Type RESTORE to continue'
  if ($confirm -cne 'RESTORE') { throw 'Restore cancelled.' }
  & pg_restore --exit-on-error --no-owner --no-acl --host "$($cfg.Host)" --port "$($cfg.Port)" --username "$($credential.UserName)" --dbname "$TargetDatabase" $BackupFile
  if ($LASTEXITCODE -ne 0) { throw "pg_restore failed with exit code $LASTEXITCODE." }
  Write-Host "RESTORE COMMAND PASS: restored into $TargetDatabase. Verify counts and application reads before relying on it."
} finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
