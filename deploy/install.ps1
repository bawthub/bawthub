# install.ps1 - BawtHub one-line install for Windows.
#
#   irm https://github.com/bawthub/bawthub/releases/latest/download/install.ps1 | iex
#
# Unattended (no questions):
#   & ([scriptblock]::Create((irm https://github.com/bawthub/bawthub/releases/latest/download/install.ps1))) -Yes
#
# BawtHub runs in Linux containers. This script sets up everything Windows
# needs, after one list of what it will do and one "Continue?":
#   - WSL 2 (Windows' built-in Linux), installed if missing
#   - its own Linux system named "BawtHub" (Ubuntu 24.04, checksum verified),
#     separate from any Linux you already have
#   - Docker Engine inside it (no Docker Desktop: Desktop only runs while
#     someone is signed in), plus NVIDIA GPU support when this PC has one
#   - a Windows startup task that keeps BawtHub running like a server, from
#     boot, with nobody signed in
#   - mirrored WSL networking and a firewall rule so phones and computers on
#     your network can reach it
# Then it runs the same signed release's install.sh inside that Linux system,
# which verifies and installs BawtHub. Re-running it is safe: finished steps
# are skipped. It asks Windows for administrator permission once.
# The release workflow stamps the two values below; an unstamped copy
# (a source checkout) uses the latest bawthub/bawthub release.
param([switch]$Yes, [switch]$Elevated, [switch]$Unattended, [switch]$Resume, [string]$Owner = '')
$ReleaseRepo = ''
$ReleaseTag = ''

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not $ReleaseRepo) { $ReleaseRepo = 'bawthub/bawthub' }
if ($ReleaseTag) { $Base = "https://github.com/$ReleaseRepo/releases/download/$ReleaseTag" }
else { $Base = "https://github.com/$ReleaseRepo/releases/latest/download" }
$Url = "$Base/install.sh"
$SelfUrl = "$Base/install.ps1"

$Distro = 'BawtHub'
$LinuxUser = 'bawthub'
$Home_ = Join-Path $env:LOCALAPPDATA 'BawtHub'
$DistroDir = Join-Path $Home_ 'wsl'
$RootfsBase = 'https://cloud-images.ubuntu.com/wsl/releases/24.04/current'
$RootfsName = 'ubuntu-noble-wsl-amd64-wsl.rootfs.tar.gz'
$Me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$TaskName = "BawtHub ($env:USERNAME)"
$WslCreator = '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}'
$Ports = @(80, 443, 3000, 8443)
$env:WSL_UTF8 = '1'
# -Yes on the install line means no questions at all; the elevated window and
# the after-restart resume skip only the "Continue?" (already answered).
$Quiet = $Unattended -or ($Yes -and -not $Elevated -and -not $Resume)

function Say([string]$Text) { Write-Host "BawtHub: $Text" }
function Stop-Install([string]$Message) {
  Write-Host ''
  Write-Host "Could not finish: $Message" -ForegroundColor Red
  Write-Host 'Fix that, then run the install line again. Finished steps are skipped.'
  if ($Elevated -and -not $Unattended) { Read-Host 'Press Enter to close' | Out-Null }
  # A plain `throw` would close the window for `irm | iex` in some hosts; return instead.
  break
}

function Invoke-Wsl([string[]]$Arguments) {
  # Read exit codes, not text. Windows PowerShell 5.1 turns native stderr
  # into a terminating error under 'Stop' even with 2>$null, so relax it here.
  $ErrorActionPreference = 'Continue'
  & wsl.exe @Arguments 2>$null | Out-Null
  return $LASTEXITCODE
}
function Test-Admin {
  ([Security.Principal.WindowsPrincipal]$([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
}
function Test-WslReady {
  # Windows 11 ships a wsl.exe stub that waits for a key press to install WSL,
  # so check for the WSL service (Store WSL) or LxssManager (inbox WSL) first.
  if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) { return $false }
  if (-not (Get-Service WSLService, LxssManager -ErrorAction SilentlyContinue)) { return $false }
  return ((Invoke-Wsl @('--status')) -eq 0)
}
function Test-Distro {
  $ErrorActionPreference = 'Continue'
  $names = & wsl.exe -l -q 2>$null
  return [bool]($names | Where-Object { $_.Trim() -eq $Distro })
}
function In-Distro([string]$Command, [string]$User = 'root') {
  return (Invoke-Wsl @('-d', $Distro, '-u', $User, '-e', 'bash', '-c', $Command))
}
function Get-WslConfigText {
  $path = Join-Path $env:USERPROFILE '.wslconfig'
  if (Test-Path $path) { return [IO.File]::ReadAllText($path) } else { return '' }
}

# ── 1. What is already in place ─────────────────────────────────────────────
if (-not $Elevated) { Say 'checking this computer...' }
# WSL, the startup task and the restart resume all belong to the Windows user
# that runs this. An elevation prompt answered with another (administrator)
# account would set them up for that account instead.
if ($Owner -and $Owner -ne $Me) {
  Stop-Install ("Windows gave permission as $Me, not $Owner. BawtHub must be installed from a Windows account " +
    'that is an administrator itself: sign in as one and run the install line there.')
}
if (-not [Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Version.Build -lt 19041) {
  Stop-Install 'BawtHub needs 64-bit Windows 10 (version 2004 or newer) or Windows 11.'
}
if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64') { Stop-Install 'BawtHub on Windows needs an Intel or AMD 64-bit processor.' }

$wslReady = Test-WslReady
$haveDistro = $wslReady -and (Test-Distro)
# Checked before anything changes: only a Linux system this installer made is changed.
if ($haveDistro -and (In-Distro 'test -e /etc/bawthub-wsl') -ne 0) {
  Stop-Install "A WSL Linux system named ""$Distro"" already exists and was not made by this installer. Rename or remove it (wsl --unregister $Distro deletes everything in it), then run the install line again."
}
$haveEngine = $haveDistro -and ((In-Distro 'docker info' $LinuxUser) -eq 0)
$hasGpu = [bool](Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue)
$haveGpu = (-not $hasGpu) -or ($haveDistro -and ((In-Distro 'test -s /etc/cdi/nvidia.yaml') -eq 0))
$haveTask = [bool](Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)
$cfg = Get-WslConfigText
$netMode = if ($cfg -match '(?im)^\s*networkingMode\s*=\s*(\w+)') { $Matches[1] } else { '' }
$haveNet = $netMode -ne '' -and $cfg -match '(?im)^\s*vmIdleTimeout\s*='
$hvFirewall = [bool](Get-Command New-NetFirewallHyperVRule -ErrorAction SilentlyContinue)
$haveRule = (-not $hvFirewall) -or [bool](Get-NetFirewallHyperVRule -Name 'BawtHub-Inbound' -ErrorAction SilentlyContinue)

# ── 2. Say what will happen, then ask once ──────────────────────────────────
$plan = @()
if (-not $wslReady) { $plan += 'Turn on WSL 2, Windows'' built-in Linux (may need one restart; the install then carries on by itself after you sign in)' }
if (-not $haveDistro) { $plan += "Add a Linux system named ""$Distro"" just for BawtHub (Ubuntu 24.04, about 400 MB; your other Linux setups are not touched)" }
if (-not $haveEngine) { $plan += 'Install Docker Engine inside it to run BawtHub''s containers' }
if (-not $haveGpu) { $plan += 'Let those containers use your NVIDIA graphics card (for fast voices)' }
if (-not $haveNet) { $plan += 'Keep WSL running instead of letting it sleep when idle, and share this PC''s network address with it so phones and computers on your Wi-Fi can reach BawtHub' }
if (-not $haveTask) { $plan += "Add a Windows startup task (""$TaskName"") so BawtHub starts when the PC turns on, even with nobody signed in" }
if (-not $haveRule) { $plan += "Open ports $($Ports -join ', ') to your network for BawtHub" }
$plan += 'Download and install BawtHub itself (about 12 GB; it asks a few questions as it goes)'

if (-not $Elevated) {
  Write-Host ''
  Write-Host 'BawtHub will do this on this computer:' -ForegroundColor Cyan
  $i = 1; foreach ($p in $plan) { Write-Host "  $i. $p"; $i++ }
  Write-Host '  Needs about 20 GB free disk space. Windows will ask for administrator permission once.'
  Write-Host ''
  if (-not $Yes) {
    $answer = Read-Host 'Continue? [Y/n]'
    if ($answer -and $answer.Trim() -notmatch '^(y|yes)$') { Write-Host 'Nothing was changed.'; return }
  }
}

# ── 3. Administrator permission (one prompt) ────────────────────────────────
if (-not (Test-Admin)) {
  $script = Join-Path $env:TEMP 'bawthub-install.ps1'
  if ($PSCommandPath) { Copy-Item $PSCommandPath $script -Force }
  else { Invoke-WebRequest $SelfUrl -OutFile $script -UseBasicParsing }
  Say 'Windows is asking for permission. The install continues in the new window that opens.'
  try {
    $argv = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$script`"", '-Yes', '-Elevated')
    $argv += @('-Owner', "`"$Me`"")
    if ($Quiet) { $argv += '-Unattended' }
    Start-Process powershell.exe -Verb RunAs -ArgumentList $argv
  } catch { Stop-Install 'Administrator permission was not given.' }
  return
}

# ── 4. WSL 2 ────────────────────────────────────────────────────────────────
if (-not $wslReady) {
  Say 'turning on WSL 2...'
  $ErrorActionPreference = 'Continue'
  & wsl.exe --install --no-distribution
  $ErrorActionPreference = 'Stop'
  if (-not (Test-WslReady)) {
    # Windows needs a restart to finish turning WSL on. Resume after sign-in.
    $resume = "powershell.exe -NoProfile -ExecutionPolicy Bypass -Command `"& ([scriptblock]::Create((irm '$SelfUrl'))) -Yes -Resume$(if ($Quiet) { ' -Unattended' })`""
    Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce' -Name 'BawtHubInstall' -Value $resume
    Write-Host ''
    Write-Host 'Windows needs to restart once to finish turning on WSL.' -ForegroundColor Yellow
    Write-Host 'After the restart, sign in and the BawtHub install carries on by itself.'
    if ($Quiet) { Write-Host 'Restart Windows when ready.' }
    elseif ((Read-Host 'Restart now? [Y/n]') -notmatch '^(n|no)$') { Restart-Computer -Force }
    return
  }
}

# ── 5. Settings: stay running, shared network ───────────────────────────────
if (-not $haveNet) {
  Say 'setting WSL to keep running and share this PC''s network...'
  $path = Join-Path $env:USERPROFILE '.wslconfig'
  $lines = [Collections.Generic.List[string]]::new()
  if ($cfg) { $lines.AddRange([string[]]($cfg -split "`r?`n")) }
  $section = -1
  for ($n = 0; $n -lt $lines.Count; $n++) { if ($lines[$n].Trim() -eq '[wsl2]') { $section = $n } }
  if ($section -lt 0) { if ($lines.Count -and $lines[$lines.Count - 1]) { $lines.Add('') }; $lines.Add('[wsl2]'); $section = $lines.Count - 1 }
  $add = @()
  if ($cfg -notmatch '(?im)^\s*vmIdleTimeout\s*=') { $add += 'vmIdleTimeout=-1' }
  if (-not $netMode) { $add += 'networkingMode=mirrored' }
  $lines.InsertRange($section + 1, [string[]]$add)
  [IO.File]::WriteAllText($path, (($lines -join "`r`n").TrimEnd() + "`r`n"))
  if ($netMode -and $netMode -ne 'mirrored') {
    Write-Host "  Note: WSL networking is set to '$netMode', so other devices may not reach BawtHub." -ForegroundColor Yellow
  }
  # New WSL settings apply after WSL restarts.
  Invoke-Wsl @('--shutdown') | Out-Null
}

# ── 6. BawtHub's Linux system ───────────────────────────────────────────────
if (-not $haveDistro) {
  Say 'downloading Ubuntu 24.04 for BawtHub''s Linux system...'
  New-Item -ItemType Directory -Force $DistroDir | Out-Null
  $tar = Join-Path $Home_ $RootfsName
  # Saved to a file: Windows PowerShell returns an untyped download as bytes.
  $sumsFile = Join-Path $Home_ 'SHA256SUMS'
  Invoke-WebRequest "$RootfsBase/SHA256SUMS" -OutFile $sumsFile -UseBasicParsing
  $sums = Get-Content $sumsFile
  $want = ($sums | Where-Object { $_ -match "\s\*?$([regex]::Escape($RootfsName))$" } | Select-Object -First 1) -replace '\s.*$', ''
  if (-not $want) { Stop-Install 'Could not read Ubuntu''s checksum list.' }
  if (-not (Test-Path $tar) -or (Get-FileHash $tar -Algorithm SHA256).Hash -ne $want.ToUpper()) {
    Invoke-WebRequest "$RootfsBase/$RootfsName" -OutFile $tar -UseBasicParsing
  }
  if ((Get-FileHash $tar -Algorithm SHA256).Hash -ne $want.ToUpper()) {
    Remove-Item $tar -Force
    Stop-Install 'The Ubuntu download did not match its checksum. Check your connection.'
  }
  Say 'setting up the Linux system...'
  if ((Invoke-Wsl @('--import', $Distro, $DistroDir, $tar, '--version', '2')) -ne 0) {
    Stop-Install "Windows could not add the $Distro Linux system (wsl --import failed)."
  }
  Remove-Item $tar -Force
  # Marks the Linux system as BawtHub's own, so a re-run may change it.
  if ((In-Distro 'touch /etc/bawthub-wsl') -ne 0) { Stop-Install 'Could not set up the Linux system.' }
}
# Its own user with passwordless sudo, systemd on, that user by default, and
# no Windows PATH (a Docker Desktop docker.exe there would shadow the engine).
$setup = @"
set -e
id -u $LinuxUser >/dev/null 2>&1 || useradd -m -s /bin/bash -G sudo $LinuxUser
echo '$LinuxUser ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/$LinuxUser && chmod 440 /etc/sudoers.d/$LinuxUser
printf '[boot]\nsystemd=true\n\n[user]\ndefault=$LinuxUser\n\n[interop]\nappendWindowsPath=false\n' > /etc/wsl.conf
"@
if ((In-Distro ($setup -replace "`r", '')) -ne 0) { Stop-Install 'Could not set up the Linux user.' }

# ── 7. Startup task: keeps BawtHub running from boot ────────────────────────
# S4U runs it at startup without anyone signed in and without storing a password.
Say 'adding the startup task...'
$action = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\wsl.exe" -Argument "-d $Distro -u root -e sh -c `"exec sleep infinity`""
$triggers = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -AtLogOn -User $Me))
$principal = New-ScheduledTaskPrincipal -UserId $Me -LogonType S4U -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $TaskName -Description 'Keeps BawtHub running (its WSL Linux system and containers).' `
  -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Force | Out-Null

# Restart the Linux system under the task, so systemd (and Docker) come up.
Invoke-Wsl @('--terminate', $Distro) | Out-Null
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Start-ScheduledTask -TaskName $TaskName
$up = $false
for ($n = 0; $n -lt 30 -and -not $up; $n++) { Start-Sleep 2; $up = (In-Distro 'systemctl is-system-running --wait >/dev/null 2>&1; true') -eq 0 }

# ── 8. Docker Engine and GPU ────────────────────────────────────────────────
if ((In-Distro 'docker info' $LinuxUser) -ne 0) {
  Say 'installing Docker Engine (a few minutes)...'
  $docker = @"
set -e
export DEBIAN_FRONTEND=noninteractive
dpkg -s docker-ce >/dev/null 2>&1 || curl -fsSL --proto '=https' https://get.docker.com | sh
usermod -aG docker $LinuxUser
systemctl enable --now docker
"@
  & wsl.exe -d $Distro -u root -e bash -c ($docker -replace "`r", '')
  if ($LASTEXITCODE -ne 0 -or (In-Distro 'docker info' $LinuxUser) -ne 0) { Stop-Install 'Docker Engine did not start inside WSL.' }
}
if ($hasGpu -and (In-Distro 'test -s /etc/cdi/nvidia.yaml') -ne 0) {
  Say 'adding NVIDIA graphics card support...'
  $gpu = @"
set -e
export DEBIAN_FRONTEND=noninteractive
if ! command -v nvidia-ctk >/dev/null; then
  curl -fsSL --proto '=https' https://nvidia.github.io/libnvidia-container/gpgkey | gpg --dearmor --yes -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
  curl -fsSL --proto '=https' https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
    | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#' \
    > /etc/apt/sources.list.d/nvidia-container-toolkit.list
  apt-get update -qq
  apt-get install -y -qq nvidia-container-toolkit
fi
mkdir -p /etc/cdi
nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml >/dev/null 2>&1
systemctl restart docker
"@
  & wsl.exe -d $Distro -u root -e bash -c ($gpu -replace "`r", '')
  if ($LASTEXITCODE -ne 0) { Write-Host '  NVIDIA support could not be added; voices will use the CPU.' -ForegroundColor Yellow }
}

# ── 9. Firewall ─────────────────────────────────────────────────────────────
if ($hvFirewall -and -not (Get-NetFirewallHyperVRule -Name 'BawtHub-Inbound' -ErrorAction SilentlyContinue)) {
  Say "opening ports $($Ports -join ', ') to your network..."
  New-NetFirewallHyperVRule -Name 'BawtHub-Inbound' -DisplayName 'BawtHub' -Direction Inbound `
    -VMCreatorId $WslCreator -Protocol TCP -LocalPorts $Ports -Action Allow | Out-Null
}

# ── 10. BawtHub itself ──────────────────────────────────────────────────────
Say "starting the BawtHub installer from github.com/$ReleaseRepo..."
# install.sh verifies the release signature before it changes anything.
$ErrorActionPreference = 'Continue'  # the installer's stderr progress is not a failure; use its exit code
# "install" skips its menu (the list above already said what happens); -Yes
# also answers its questions with their defaults.
$noAsk = if ($Quiet) { 'BAWTHUB_NONINTERACTIVE=1 ' } else { '' }
& wsl.exe -d $Distro -u $LinuxUser --cd '~' -e bash -c "set -o pipefail; curl -fsSL --proto '=https' '$Url' | ${noAsk}bash -s -- install"
$rc = $LASTEXITCODE
Write-Host ''
if ($rc -ne 0) {
  Write-Host 'The BawtHub installer stopped. Read its message above; its log is in WSL under ~/.local/state/bawthub/.' -ForegroundColor Yellow
} else {
  Write-Host 'Done. On this computer:' -ForegroundColor Green
  Write-Host "  - BawtHub runs in its own Linux system ""$Distro"" with Docker Engine$(if ($hasGpu) { ' and your NVIDIA card' })."
  Write-Host "  - The startup task ""$TaskName"" keeps it running from boot, even with nobody signed in."
  Write-Host '  - Open BawtHub at the address shown above.'
  Write-Host '  To remove it later: wsl --unregister BawtHub  and delete the startup task.'
}
if ($Elevated -and -not $Unattended) { Read-Host 'Press Enter to close' | Out-Null }
