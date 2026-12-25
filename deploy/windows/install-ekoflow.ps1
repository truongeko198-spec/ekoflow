<#
.SYNOPSIS
  Installs or updates EkoFlow on a Windows PC and runs it in the background on every boot.

.DESCRIPTION
  Run in PowerShell as Administrator. Running it again updates the code and restarts EkoFlow;
  the data folder and the settings file are kept.

  The server listens on 127.0.0.1 only. Users reach it through the Cloudflare Tunnel
  (cloudflared), which is installed separately with the tunnel's own token.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install-ekoflow.ps1 -AdminEmail trantruong@ekotech.io.vn
#>
[CmdletBinding()]
param(
  [string]$InstallRoot = 'C:\EkoFlow',
  [string]$PublicUrl = 'https://app.ekotech.io.vn',
  [string]$AdminEmail = '',
  [string]$RepoUrl = 'https://github.com/truongeko198-spec/ekoflow.git',
  [string]$Branch = 'main',
  [int]$Port = 3840,
  [int]$OpsPort = 3841,
  [switch]$SkipPowerSettings
)

$ErrorActionPreference = 'Stop'
$TaskName = 'EkoFlow Server'
$MinNodeMajor = 24

function Write-Step([string]$Message) { Write-Host "==> $Message" -ForegroundColor Cyan }

function Assert-Administrator {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Hay mo PowerShell bang "Run as administrator" roi chay lai.'
  }
}

function Update-SessionPath {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = "$machine;$user"
}

function Get-NodeMajor {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { return 0 }
  $version = (& node --version) -replace '^v', ''
  return [int]($version.Split('.')[0])
}

function Install-WingetPackage([string]$Id) {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    throw "Khong tim thay winget. Cai 'App Installer' tu Microsoft Store roi chay lai."
  }
  & winget install --id $Id -e --silent --accept-source-agreements --accept-package-agreements
  if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne -1978335189) {
    throw "winget khong cai duoc $Id (ma loi $LASTEXITCODE)."
  }
  Update-SessionPath
}

function Invoke-Checked([string]$File, [string[]]$Arguments, [string]$WorkDir) {
  Push-Location $WorkDir
  try {
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$File $($Arguments -join ' ') that bai (ma loi $LASTEXITCODE)." }
  } finally {
    Pop-Location
  }
}

Assert-Administrator

$AppDir = Join-Path $InstallRoot 'app'
$DataDir = Join-Path $InstallRoot 'data'
$LogDir = Join-Path $InstallRoot 'logs'
$EnvFile = Join-Path $InstallRoot 'ekoflow.env'
$RunScript = Join-Path $InstallRoot 'run-ekoflow.cmd'
New-Item -ItemType Directory -Force -Path $InstallRoot, $DataDir, $LogDir | Out-Null

Write-Step "Kiem tra Node.js $MinNodeMajor tro len"
if ((Get-NodeMajor) -lt $MinNodeMajor) {
  Install-WingetPackage 'OpenJS.NodeJS.LTS'
  if ((Get-NodeMajor) -lt $MinNodeMajor) {
    throw "Can Node.js $MinNodeMajor tro len. Hay cai ban LTS moi nhat tai nodejs.org roi chay lai."
  }
}
$NodeExe = (Get-Command node).Source
$NpmCmd = Join-Path (Split-Path $NodeExe) 'npm.cmd'

Write-Step 'Kiem tra Git'
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Install-WingetPackage 'Git.Git' }

Write-Step 'Lay ma nguon EkoFlow'
if (Test-Path (Join-Path $AppDir '.git')) {
  Invoke-Checked 'git' @('fetch', '--depth', '1', 'origin', $Branch) $AppDir
  Invoke-Checked 'git' @('reset', '--hard', "origin/$Branch") $AppDir
} else {
  Invoke-Checked 'git' @('clone', '--depth', '1', '--branch', $Branch, $RepoUrl, $AppDir) $InstallRoot
}

Write-Step 'Cai thu vien va build giao dien'
Invoke-Checked $NpmCmd @('ci', '--omit=dev', '--no-audit', '--no-fund') (Join-Path $AppDir 'server')
Invoke-Checked $NpmCmd @('ci', '--no-audit', '--no-fund') (Join-Path $AppDir 'client')
$env:EKOFLOW_DEFAULT_SERVER = $PublicUrl
Invoke-Checked $NpmCmd @('run', 'build') (Join-Path $AppDir 'client')
Invoke-Checked $NpmCmd @('run', 'build:ops') (Join-Path $AppDir 'client')

if (-not (Test-Path $EnvFile)) {
  Write-Step "Tao file cau hinh $EnvFile"
  $adminLine = if ($AdminEmail) { "EKOFLOW_ADMIN_EMAIL=$AdminEmail" } else { '# EKOFLOW_ADMIN_EMAIL=' }
  @(
    'NODE_ENV=production'
    "PORT=$Port"
    'EKOFLOW_HOST=127.0.0.1'
    "PUBLIC_BASE_URL=$PublicUrl"
    'EKOFLOW_BEHIND_CLOUDFLARE=1'
    'EKOFLOW_CLEAN_START=1'
    "EKOFLOW_DATA_ROOT=$DataDir"
    'EKOFLOW_DISABLE_PUBLIC_OPS=1'
    "EKOFLOW_OPS_PORT=$OpsPort"
    'EKOFLOW_OPS_HOST=127.0.0.1'
    $adminLine
    '# Mat khau admin lan dau (it nhat 8 ky tu). De trong thi mat khau ngau nhien duoc ghi vao logs\server.log.'
    '# EKOFLOW_ADMIN_PASSWORD='
    'MAIL_FROM=EkoFlow <noreply@ekotech.io.vn>'
    '# RESEND_API_KEY='
  ) | Set-Content -Path $EnvFile -Encoding ASCII
  icacls $EnvFile /inheritance:r /grant:r 'SYSTEM:F' 'Administrators:F' | Out-Null
} else {
  Write-Step "Giu nguyen file cau hinh $EnvFile"
}

Write-Step 'Tao lenh chay nen'
@(
  '@echo off'
  "cd /d `"$AppDir\server`""
  ':loop'
  "`"$NodeExe`" --env-file=`"$EnvFile`" index.mjs >> `"$LogDir\server.log`" 2>&1"
  "echo [%date% %time%] EkoFlow stopped with code %errorlevel%, restarting in 5s >> `"$LogDir\server.log`""
  'timeout /t 5 /nobreak > nul'
  'goto loop'
) | Set-Content -Path $RunScript -Encoding ASCII

Write-Step "Dang ky '$TaskName' tu chay khi bat may"
$existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($existing) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -like "*$EnvFile*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
}
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$RunScript`"" -WorkingDirectory $InstallRoot
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings | Out-Null
Start-ScheduledTask -TaskName $TaskName

if (-not $SkipPowerSettings) {
  Write-Step 'Tat ngu khi cam sac va giu may chay khi gap nap'
  powercfg /change standby-timeout-ac 0 | Out-Null
  powercfg /change hibernate-timeout-ac 0 | Out-Null
  powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0 | Out-Null
  powercfg /setactive SCHEME_CURRENT | Out-Null
}

Write-Step 'Cho EkoFlow khoi dong'
$healthy = $false
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Seconds 2
  try {
    $res = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/health" -UseBasicParsing -TimeoutSec 3
    if ($res.StatusCode -eq 200) { $healthy = $true; break }
  } catch {}
}

if ($healthy) {
  Write-Host ''
  Write-Host "EkoFlow dang chay: http://127.0.0.1:$Port (cong khai qua $PublicUrl khi cloudflared da cai)" -ForegroundColor Green
  Write-Host "Bang dieu khien EkoTech (chi mo tren may nay): http://127.0.0.1:$OpsPort" -ForegroundColor Green
  Write-Host "Nhat ky: $LogDir\server.log"
} else {
  Write-Warning "EkoFlow chua phan hoi sau 2 phut. Xem $LogDir\server.log"
  exit 1
}
