param(
  [switch]$Configure,
  [switch]$Backup,
  [switch]$Schedule
)
$ErrorActionPreference = 'Stop'
$AppDir = Join-Path $env:APPDATA 'Honeysworld'
$ConfigPath = Join-Path $AppDir 'postgres-backup.json'
$CredentialPath = Join-Path $AppDir 'postgres-credential.xml'
function Get-BackupConfig {
  if (!(Test-Path $ConfigPath) -or !(Test-Path $CredentialPath)) { throw 'Run once with -Configure before taking backups.' }
  return Get-Content -Raw $ConfigPath | ConvertFrom-Json
}
if ($Configure) {
  New-Item -ItemType Directory -Force -Path $AppDir | Out-Null
  $hostName = Read-Host 'Supabase PostgreSQL host [aws-1-eu-west-1.pooler.supabase.com]'
  if ([string]::IsNullOrWhiteSpace($hostName)) { $hostName = 'aws-1-eu-west-1.pooler.supabase.com' }
  $portText = Read-Host 'PostgreSQL port [5432]'; if ([string]::IsNullOrWhiteSpace($portText)) { $portText = '5432' }
  $database = Read-Host 'Database name [postgres]'; if ([string]::IsNullOrWhiteSpace($database)) { $database = 'postgres' }
  $username = Read-Host 'PostgreSQL username [postgres.kizcsaclzrwnavgbdryt]'
  if ([string]::IsNullOrWhiteSpace($username)) { $username = 'postgres.kizcsaclzrwnavgbdryt' }
  $backupDir = Read-Host 'Private backup folder (prefer a private cloud-synced folder or external drive)'
  if ([string]::IsNullOrWhiteSpace($hostName) -or [string]::IsNullOrWhiteSpace($username) -or [string]::IsNullOrWhiteSpace($backupDir)) { throw 'Host, username and backup folder are required.' }
  New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
  $credential = Get-Credential -UserName $username -Message 'Enter the PostgreSQL password. Windows encrypts this credential for your Windows user.'
  if (!$credential) { throw 'Credential setup cancelled.' }
  $credential | Export-Clixml -Path $CredentialPath
  [ordered]@{ Host=$hostName.Trim(); Port=[int]$portText; Database=$database.Trim(); BackupDirectory=(Resolve-Path $backupDir).Path } | ConvertTo-Json | Set-Content -Encoding UTF8 $ConfigPath
  Write-Host "Configuration saved under $AppDir. The password is DPAPI-protected for this Windows user."
  exit 0
}
if ($Schedule) {
  $null = Get-BackupConfig
  $scriptPath = $MyInvocation.MyCommand.Path
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`" -Backup"
  $trigger = New-ScheduledTaskTrigger -Daily -At '7:00PM'
  $principal = New-ScheduledTaskPrincipal -UserId "$($env:USERDOMAIN)\$($env:USERNAME)" -LogonType Interactive -RunLevel Limited
  Register-ScheduledTask -TaskName 'Honeysworld PostgreSQL Daily Backup' -Action $action -Trigger $trigger -Principal $principal -Description 'Creates and verifies a private daily Honeysworld PostgreSQL backup.' -Force | Out-Null
  Write-Host 'Scheduled daily backup for 7:00 PM while this Windows user is logged in.'
  exit 0
}
if ($Backup) {
  $cfg = Get-BackupConfig
  if (!(Get-Command pg_dump -ErrorAction SilentlyContinue)) { throw 'pg_dump is not installed or not on PATH.' }
  if (!(Get-Command pg_restore -ErrorAction SilentlyContinue)) { throw 'pg_restore is not installed or not on PATH.' }
  $credential = Import-Clixml -Path $CredentialPath
  $env:PGPASSWORD = $credential.GetNetworkCredential().Password
  try {
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $dumpPath = Join-Path $cfg.BackupDirectory "honeysworld-postgres-$stamp.dump"
    $dumpArgs = @('--format=custom','--no-owner','--no-acl','--no-password','--host',"$($cfg.Host)",'--port',"$($cfg.Port)",'--username',"$($credential.UserName)",'--dbname',"$($cfg.Database)",'--file',"$dumpPath")
    & pg_dump @dumpArgs
    if ($LASTEXITCODE -ne 0 -or !(Test-Path $dumpPath) -or (Get-Item $dumpPath).Length -eq 0) { throw "pg_dump failed with exit code $LASTEXITCODE." }
    & pg_restore --list $dumpPath | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Backup archive verification failed.' }
    $hash = (Get-FileHash -Algorithm SHA256 $dumpPath).Hash
    [ordered]@{ createdAt=(Get-Date).ToUniversalTime().ToString('o'); database=$cfg.Database; file=(Split-Path $dumpPath -Leaf); bytes=(Get-Item $dumpPath).Length; sha256=$hash; archiveVerified=$true } | ConvertTo-Json | Set-Content -Encoding UTF8 "$dumpPath.manifest.json"
    Get-ChildItem -Path $cfg.BackupDirectory -Filter 'honeysworld-postgres-*.dump' | Sort-Object LastWriteTime -Descending | Select-Object -Skip 30 | ForEach-Object {
      $manifest = "$($_.FullName).manifest.json"; Remove-Item -LiteralPath $_.FullName -Force
      if (Test-Path $manifest) { Remove-Item -LiteralPath $manifest -Force }
    }
    Write-Host "BACKUP PASS: $dumpPath"; Write-Host "SHA-256: $hash"
    Write-Host 'Archive structure verified. A separate restore test is still required.'
  } finally { Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue }
  exit 0
}
Write-Host 'Run -Configure once, then run -Schedule to register the daily 7:00 PM task.'
