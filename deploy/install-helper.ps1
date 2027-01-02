# install-helper.ps1 - let this Windows PC run code tests for a BawtHub on
# another computer (TASK-4948). Mac and Linux: install-helper.sh.
#
#   irm https://github.com/bawthub/bawthub/releases/latest/download/install-helper.ps1 | iex
#
# The BawtHub installer opens it as "Help another computer". It needs Docker
# Desktop and nothing else: no BawtHub install, no administrator permission, no
# open port, no login for bots. It
#   1. builds one small container from deploy/helper,
#   2. writes how long nobody has used this PC, for "Only when idle",
#   3. shows a code to enter in BawtHub, then keeps the container running.
# Run it again to pair again or to stop helping.
# $env:BAWTHUB_ADDRESS answers the address question.
# The release workflow stamps the two values below; an unstamped copy uses the
# latest bawthub/bawthub release.
$ReleaseRepo = ''
$ReleaseTag = ''

$ErrorActionPreference = 'Stop'
if (-not $ReleaseRepo) { $ReleaseRepo = 'bawthub/bawthub' }
if ($ReleaseTag) { $Base = "https://github.com/$ReleaseRepo/releases/download/$ReleaseTag" }
else { $Base = "https://github.com/$ReleaseRepo/releases/latest/download" }
$Name = 'bawthub-helper'
$Folder = Join-Path $env:LOCALAPPDATA 'BawtHub-Helper'
$State = Join-Path $Folder 'state'
$KeyFile = Join-Path $State 'key'
$IdleScript = Join-Path $Folder 'idle.ps1'
$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'

function Say([string]$Text) { Write-Host "BawtHub: $Text" }
function Stop-Install([string]$Message) {
  Write-Host ''
  Write-Host "Could not finish: $Message" -ForegroundColor Red
  break
}
# Exit codes only: Windows PowerShell 5.1 turns a program's messages into errors under 'Stop'.
function Invoke-Docker([string[]]$Arguments, [switch]$Show) {
  $ErrorActionPreference = 'Continue'
  if ($Show) { & docker.exe @Arguments | Out-Host } else { & docker.exe @Arguments 2>$null | Out-Null }
  return $LASTEXITCODE
}

# A container can't see the keyboard or mouse, so a tiny script in this sign-in
# writes the seconds since someone last used them. Nothing else is recorded.
# It ends when its file is removed.
$IdleCode = @'
# Writes how many seconds ago someone last used this PC, for BawtHub's "Only
# when idle". Made by install-helper.ps1.
$mine = New-Object Threading.Mutex($false, 'Local\BawtHubHelperIdle')
if (-not $mine.WaitOne(0)) { exit }
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class LastInput {
  [StructLayout(LayoutKind.Sequential)] struct Info { public uint Size; public uint Time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref Info info);
  public static long Seconds() {
    var info = new Info(); info.Size = (uint)Marshal.SizeOf(info);
    if (!GetLastInputInfo(ref info)) return -1;
    return unchecked((uint)Environment.TickCount - info.Time) / 1000;
  }
}
"@
$file = Join-Path $PSScriptRoot 'state\idle'
while (Test-Path $PSCommandPath) {
  $seconds = [LastInput]::Seconds()
  if ($seconds -ge 0) {
    try { [IO.File]::WriteAllText("$file.new", "$seconds"); Move-Item "$file.new" $file -Force } catch { }
  }
  Start-Sleep -Seconds 20
}
'@

function Start-Idle {
  [IO.File]::WriteAllText($IdleScript, $IdleCode)
  # conhost --headless: no window, not even for a moment.
  $arguments = "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File ""$IdleScript"""
  New-ItemProperty -Path $RunKey -Name $Name -Value "conhost.exe $arguments" -PropertyType String -Force | Out-Null
  # A remote sign-in has no keyboard or mouse of its own to measure.
  if ((Get-Process -Id $PID).SessionId -eq 0) { return }
  Start-Process conhost.exe -ArgumentList $arguments -WindowStyle Hidden
  foreach ($i in 1..20) { if (Test-Path (Join-Path $State 'idle')) { return }; Start-Sleep -Milliseconds 500 }
}
function Stop-Idle {
  Remove-ItemProperty $RunKey -Name $Name -ErrorAction SilentlyContinue
  Remove-Item $IdleScript, (Join-Path $State 'idle') -Force -ErrorAction SilentlyContinue
}
# Docker restarts the helper by itself, so nothing counts as stopped until Docker
# says the container is gone.
function Remove-Container {
  $ErrorActionPreference = 'Continue'
  Invoke-Docker @('rm', '-f', $Name) | Out-Null
  $left = & docker.exe ps -aq --filter "name=^/$Name`$" 2>$null
  return ($LASTEXITCODE -eq 0) -and (-not $left)
}
function Remove-Helper {
  if (-not (Remove-Container)) {
    Stop-Install 'Docker did not remove the helper, so this PC may still be helping. Check that Docker Desktop is running, then run this again and choose Stop helping.'
  }
  Stop-Idle
  Invoke-Docker @('rmi', $Name) | Out-Null
  Remove-Item $Folder -Recurse -Force -ErrorAction SilentlyContinue
  if (Test-Path $KeyFile) { Stop-Install "the helper stopped, but its key is still in $State. Run this again and choose Stop helping." }
  Say 'this PC no longer helps. In BawtHub, open Settings > Helper PCs and choose Remove PC to take it off the list.'
}

if (-not (Get-Command docker.exe -ErrorAction SilentlyContinue)) {
  Stop-Install 'Docker is not installed. Install Docker Desktop from https://docs.docker.com/desktop/setup/install/windows-install/, start it, then run this again.'
}
if ((Invoke-Docker @('info')) -ne 0) { Stop-Install 'Docker is not running. Start Docker Desktop, wait until it is ready, then run this again.' }
if ("$(& docker.exe info --format '{{.OSType}}')".Trim() -ne 'linux') {
  Stop-Install 'Docker is set to Windows containers. Right-click the Docker icon by the clock, choose "Switch to Linux containers", then run this again.'
}

if ((Test-Path $KeyFile) -and -not $env:BAWTHUB_ADDRESS) {
  Write-Host ''
  Write-Host 'This PC is already set up to help.' -ForegroundColor Cyan
  Write-Host ''
  Write-Host '  1) Pair it again with a new code'
  Write-Host '  2) Stop helping'
  Write-Host '  3) Quit'
  Write-Host ''
  switch ("$(Read-Host 'Choose [3]')".Trim()) {
    '1' { $pairAgain = $true }
    '2' { Remove-Helper }
  }
  if (-not $pairAgain) { return }
}

$address = "$env:BAWTHUB_ADDRESS".Trim()
if (-not $address) {
  Write-Host ''
  Write-Host 'This PC will run code tests in Docker for your BawtHub, which runs on another computer.'
  Write-Host 'It gets a copy of the project code. Bots get no login here.'
  Write-Host ''
  $address = "$(Read-Host 'Your BawtHub''s address, as your browser shows it')".Trim()
}
if (-not $address) { Stop-Install 'it needs the address you open BawtHub at.' }

# A source checkout has the files beside this script.
$source = if ($env:BAWTHUB_HELPER_SOURCE) { $env:BAWTHUB_HELPER_SOURCE } else { "$Base/helper.tar.gz" }
if ($PSScriptRoot -and (Test-Path (Join-Path $PSScriptRoot 'helper\helper.py'))) { $source = Join-Path $PSScriptRoot 'helper' }
Say 'preparing the helper...'
if ((Invoke-Docker @('build', '--quiet', '--tag', $Name, $source) -Show) -ne 0) { Stop-Install 'Docker could not build the helper. Read its message above.' }

New-Item -ItemType Directory -Force -Path $State | Out-Null
$system = "$((Get-CimInstance Win32_OperatingSystem).Caption)" -replace '^Microsoft ', ''
$options = @('-e', "BAWTHUB_ADDRESS=$address", '-v', "${State}:/state", '-v', '/var/run/docker.sock:/var/run/docker.sock')
try {
  Start-Idle
  $paired = (Invoke-Docker (@('run', '--rm') + $options + @('-e', "HELPER_NAME=$env:COMPUTERNAME", '-e', "HELPER_SYSTEM=$system", $Name, 'pair')) -Show) -eq 0
} finally {
  # A failed or cancelled first pairing leaves nothing running.
  if (-not (Test-Path $KeyFile)) { Stop-Idle }
}
if (-not $paired) { return }
if (-not (Remove-Container)) { Stop-Install 'Docker did not remove the old helper. Check that Docker Desktop is running, then run this again.' }
if ((Invoke-Docker (@('run', '-d', '--name', $Name, '--restart', 'unless-stopped', '--log-driver', 'local', '--log-opt', 'max-size=5m') + $options + @($Name)) -Show) -ne 0) {
  Stop-Install 'Docker could not start the helper. Read its message above.'
}
Say 'done. This PC helps whenever Docker Desktop is running. To stop, run this again.'
