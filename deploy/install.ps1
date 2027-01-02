# install.ps1 - BawtHub one-line install for Windows.
#
#   irm https://github.com/bawthub/bawthub/releases/latest/download/install.ps1 | iex
#
# Unattended (no questions):
#   & ([scriptblock]::Create((irm https://github.com/bawthub/bawthub/releases/latest/download/install.ps1))) -Yes
# Unattended installs start BawtHub at sign-in with ordinary rights. Add
# -AlwaysRunning to keep it running from boot with nobody signed in (needs, and
# runs with, administrator rights). On a PC that already has BawtHub, -Yes with
# -AlwaysRunning or -SignInOnly switches between the two and updates BawtHub.
#
# BawtHub runs in Linux containers. This script sets up everything Windows
# needs, after one list of what it will do and one "Continue?":
#   - WSL 2 (Windows' built-in Linux), installed if missing
#   - its own Linux system named "BawtHub" (Ubuntu 24.04, checksum verified),
#     separate from any Linux you already have
#   - Docker Engine inside it (no Docker Desktop: Desktop only runs while
#     someone is signed in), plus NVIDIA GPU support when this PC has one
#   - a Windows startup task that starts BawtHub when you sign in (or, if you
#     choose, keeps it running like a server from boot with nobody signed in)
#   - mirrored WSL networking and a firewall rule so phones and computers on
#     your network can reach it
# Then it runs the same signed release's install.sh inside that Linux system,
# which verifies and installs BawtHub. Re-running it is safe: finished steps
# are skipped. It asks Windows for administrator permission once. On a PC that
# already has BawtHub it offers to open, update, change or uninstall it instead.
# The release workflow stamps the two values below; an unstamped copy
# (a source checkout) uses the latest bawthub/bawthub release.
#
# Remove, in PowerShell or Command Prompt:
#   bh uninstall
# If bh is missing (Windows refuses to run the .ps1 without -ExecutionPolicy):
#   powershell -ExecutionPolicy Bypass -File "$env:LOCALAPPDATA\BawtHub\bin\install.ps1" -Uninstall
param([switch]$Yes, [switch]$Elevated, [switch]$Unattended, [switch]$Resume, [switch]$Update, [string]$Owner = '', [int]$Starter = 0,
  [switch]$AlwaysRunning, [switch]$SignInOnly,
  [switch]$Uninstall, [switch]$RemoveTask, [switch]$EraseDistro, [switch]$RemoveWslSettings)
$ReleaseRepo = ''
$ReleaseTag = ''

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not $ReleaseRepo) { $ReleaseRepo = 'bawthub/bawthub' }
if ($ReleaseTag) { $Base = "https://github.com/$ReleaseRepo/releases/download/$ReleaseTag" }
else { $Base = "https://github.com/$ReleaseRepo/releases/latest/download" }
$Url = "$Base/install.sh"
$SelfUrl = "$Base/install.ps1"

$LinuxUser = 'bawthub'
$Home_ = Join-Path $env:LOCALAPPDATA 'BawtHub'
$DistroDir = Join-Path $Home_ 'wsl'
$BinDir = Join-Path $Home_ 'bin'
$WslAddedFile = Join-Path $Home_ 'wslconfig-added.txt'
$RootfsBase = 'https://cloud-images.ubuntu.com/wsl/releases/24.04/current'
$RootfsName = 'ubuntu-noble-wsl-amd64-wsl.rootfs.tar.gz'
# >>> startup-task (install.sh also runs this block, to update an existing task)
$Distro = 'BawtHub'
$Me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$TaskName = "BawtHub ($env:USERNAME)"
# Whatever starts WSL lends its Windows rights to every Windows program and
# Windows file opened from inside the Linux system, and to any bots you let use
# this computer. So by default the task runs with your ordinary rights and starts
# at sign-in (Interactive, Limited): nothing in there becomes administrator on
# Windows. The task also starts every minute, in case WSL stops while you are
# signed in; it stops when you sign out, which is fine — nobody is using it then.
#
# Running like a server, on from boot with nobody signed in (S4U), is a separate
# choice (-AlwaysRunning): Windows then gives the task full administrator rights
# whatever its RunLevel, so everything inside the Linux system is administrator
# too. S4U needs nobody signed in and stores no password; it also runs the
# per-minute trigger and survives later sign-outs.
#
# An existing task keeps its mode unless -AlwaysRunning or -SignInOnly asks for
# the other one; an update passes neither.
function Test-AlwaysRunning($Task) { "$($Task.Principal.LogonType)" -eq 'S4U' }
function Set-StartupTask {
  $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  $nobodySignedIn = if ($AlwaysRunning) { $true } elseif ($SignInOnly) { $false } else { Test-AlwaysRunning $existing }
  # conhost --headless: signed in, wsl.exe alone would leave an empty window open.
  $action = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\conhost.exe" -Argument "--headless $env:WINDIR\System32\wsl.exe -d $Distro -u root -e sh -c `"exec sleep infinity`""
  $everyMinute = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Minutes 1)
  if ($nobodySignedIn) {
    $triggers = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -AtLogOn -User $Me), $everyMinute)
    $principal = New-ScheduledTaskPrincipal -UserId $Me -LogonType S4U -RunLevel Highest
  } else {
    $triggers = @((New-ScheduledTaskTrigger -AtLogOn -User $Me), $everyMinute)
    $principal = New-ScheduledTaskPrincipal -UserId $Me -LogonType Interactive -RunLevel Limited
  }
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -StartWhenAvailable `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $TaskName -Description 'Keeps BawtHub running (its WSL Linux system and containers).' `
    -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Force | Out-Null
}
# Whether a task (or none) already starts again by itself (either mode).
function Test-StartupTask($Task) {
  [bool]($Task.Triggers | Where-Object { $_.Repetition.Interval })
}
function Test-Admin {
  ([Security.Principal.WindowsPrincipal]$([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
}
# Home and work networks only: not the Wi-Fi in a cafe.
$RuleName = 'BawtHub-Inbound'
$RuleProfiles = @('Domain', 'Private')
function Test-FirewallRule($Rule) { "$($Rule.Profiles)" -eq ($RuleProfiles -join ', ') }
# Windows calls many home networks public, and there the rule lets nobody in.
function Test-PublicNetwork {
  $online = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue |
    Where-Object { "$($_.IPv4Connectivity)" -eq 'Internet' })
  $online.Count -gt 0 -and -not ($online | Where-Object { "$($_.NetworkCategory)" -ne 'Public' })
}
# <<< startup-task
$ReasonFile = Join-Path $env:TEMP 'bawthub-install-stopped.txt'
$WslCreator = '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}'
$Ports = @(80, 443, 3000, 8443)
$env:WSL_UTF8 = '1'
# -Yes on the install line means no questions at all; the elevated window and
# the after-restart resume skip only the "Continue?" (already answered).
$Quiet = $Unattended -or ($Yes -and -not $Elevated -and -not $Resume)

# >>> install-log
# The whole install in one file Windows can open: what this script said, and the
# logs from inside Linux. Never the setup code, which is a password.
$InstallLog = Join-Path $Home_ 'install.log'
function Write-Log([string[]]$Lines) {
  if ($Uninstall) { return }  # it removes this folder
  try {
    New-Item -ItemType Directory -Force $Home_ | Out-Null
    if ((Test-Path $InstallLog) -and (Get-Item $InstallLog).Length -gt 5MB) { Move-Item $InstallLog "$InstallLog.old" -Force }
    $safe = @($Lines | ForEach-Object { "$_" -replace '(?i)(#code=|setup code:\s*|OWNER_SETUP_CODE=)\S+', '$1(hidden)' })
    [IO.File]::AppendAllText($InstallLog, (($safe -join "`r`n") + "`r`n"))
  } catch { }  # a log that can't be written never stops the install
}
# What a command inside Linux prints. As base64: see Invoke-QuietStep.
function Read-Linux([string]$Command, [string]$User) {
  $ErrorActionPreference = 'Continue'
  $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($Command -replace "`r", '')))
  $was = $null
  try { $was = [Console]::OutputEncoding; [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
  & wsl.exe -d $Distro -u $User --cd '~' -e bash -c "bash <(echo $encoded | base64 -d)" 2>$null
  try { if ($was) { [Console]::OutputEncoding = $was } } catch { }
}
function Add-LinuxLog([string]$Title, [string[]]$Lines) {
  if ($Lines) { Write-Log (@("--- $Title ---") + $Lines + "--- end of $Title ---") }
}
# <<< install-log
function Say([string]$Text) {
  Write-Host "BawtHub: $Text"
  Write-Log "$(Get-Date -Format 'HH:mm:ss') $Text"
}
# An error nobody planned for (a failed download) still reaches the log and the
# window this was started from.
trap {
  Write-Log "Stopped: $_"
  if ($Elevated) { try { [IO.File]::WriteAllText($ReasonFile, "$_") } catch { } }
  break
}
# For uninstall questions: drop anything typed before the question was shown, so
# a stray key pressed during a slow step never answers it. No console: nothing to drop.
function Read-Fresh([string]$Prompt) {
  try { while ([Console]::KeyAvailable) { [Console]::ReadKey($true) | Out-Null } } catch { }
  Read-Host $Prompt
}
# Under every failure, also one that says running it again won't help: no advice, just the fact.
$AgainNote = 'If you run the install line again, finished steps are skipped.'
function Stop-Install([string]$Message) {
  Write-Host ''
  Write-Host "Could not finish: $Message" -ForegroundColor Red
  Write-Host $AgainNote
  Write-Log "Could not finish: $Message"
  if (-not $Uninstall) { Show-LogPath }
  if ($Elevated) {
    # The window this was started from repeats the reason once this one is gone.
    try { [IO.File]::WriteAllText($ReasonFile, $Message) } catch { }
    if (-not $Unattended) { Read-Host 'Press Enter to close' | Out-Null }
    exit 1
  }
  # A plain `throw` would close the window for `irm | iex` in some hosts; return instead.
  break
}

function Show-LogPath {
  if (Test-Path $InstallLog) { Write-Host "  Install log: $InstallLog"; Write-Host "  To read it, run: notepad ""$InstallLog""" }
}
# A download that fails ends the run in plain words; the exact error is in the log.
function Save-Download([string]$From, [string]$To, [string]$What) {
  try { Invoke-WebRequest $From -OutFile $To -UseBasicParsing }
  catch {
    Write-Log "Download failed: ${From}: $_"
    Stop-Install "$What could not be downloaded. Check your internet connection."
  }
}

function Invoke-Wsl([string[]]$Arguments) {
  # Read exit codes, not text. Windows PowerShell 5.1 turns native stderr
  # into a terminating error under 'Stop' even with 2>$null, so relax it here.
  $ErrorActionPreference = 'Continue'
  & wsl.exe @Arguments 2>$null | Out-Null
  return $LASTEXITCODE
}
function Test-WslReady {
  # Windows 11 ships a wsl.exe stub that waits for a key press to install WSL,
  # so check for the WSL service (Store WSL) or LxssManager (inbox WSL) first.
  if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) { return $false }
  if (-not (Get-Service WSLService, LxssManager -ErrorAction SilentlyContinue)) { return $false }
  return ((Invoke-Wsl @('--status')) -eq 0)
}
# Whether WSL 2 can start a Linux system now. `wsl --status` also succeeds while
# Virtual Machine Platform still waits for a restart (seen with WSL 3.0.5); the
# service that runs its virtual machines only exists after that restart.
function Test-Wsl2Runs {
  return ((Test-WslReady) -and [bool](Get-Service vmcompute -ErrorAction SilentlyContinue))
}
function Test-Distro {
  $ErrorActionPreference = 'Continue'
  $names = & wsl.exe -l -q 2>$null
  return [bool]($names | Where-Object { $_.Trim() -eq $Distro })
}
function In-Distro([string]$Command, [string]$User = 'root') {
  return (Invoke-Wsl @('-d', $Distro, '-u', $User, '-e', 'bash', '-c', $Command))
}
# This script as a file, for a new window: a copy of the file it runs from, or
# a download when it was piped (irm | iex).
function Get-ScriptFile {
  $script = Join-Path $env:TEMP 'bawthub-install.ps1'
  if (-not $PSCommandPath) { Save-Download $SelfUrl $script 'The BawtHub installer' }
  elseif ($PSCommandPath -ne $script) { Copy-Item $PSCommandPath $script -Force }
  return $script
}

# ── The BawtHub inside the Linux system ─────────────────────────────────────
# install.sh knows what is installed, its address and whether setup is finished
# (its "open" action). An installation from before that action uses a download.
# STATE is none, unfinished, removed, no-docker, stopped or running. RETRY is the
# menu choice for an address that could not be set up. The setup code is never
# part of this.
function Get-BawtHub {
  $ErrorActionPreference = 'Continue'
  $facts = @{ STATE = ''; ADDRESS = ''; SETUP = ''; RETRY = '' }
  # Read line by line: WAIT comes first, while a BawtHub that is still starting is given time to answer.
  & wsl.exe -d $Distro -u $LinuxUser --cd '~' -e bash -c "bash bawthub/deploy/install.sh open --facts 2>/dev/null || curl -fsSL --proto '=https' '$Url' | bash -s -- open --facts" 2>$null | ForEach-Object {
    if ("$_" -match '^WAIT=') { Write-Host 'BawtHub is still starting. Waiting for it to answer...' }
    elseif ("$_" -match '^(STATE|ADDRESS|SETUP|RETRY)=(.*)$') { $facts[$Matches[1]] = $Matches[2].Trim() }
  }
  return $facts
}
# Shows the address (and the setup link and code until there is an owner
# account) in this window and opens the browser of the person signed in to
# Windows. An administrator window must not start the browser itself, or it
# would run as administrator: it asks the desktop to.
function Open-BawtHub([switch]$BrowserOnly) {
  $ErrorActionPreference = 'Continue'
  $admin = Test-Admin
  if (-not $BrowserOnly) {
    $quietly = if ($admin -or $Quiet) { 'export BAWTHUB_NO_BROWSER=1;' } else { '' }
    & wsl.exe -d $Distro -u $LinuxUser --cd '~' -e bash -c "$quietly if grep -q -e --facts bawthub/deploy/install.sh 2>/dev/null; then bash bawthub/deploy/install.sh open; else curl -fsSL --proto '=https' '$Url' | bash -s -- open; fi"
    if ($LASTEXITCODE -ne 0) { return }
  }
  if (-not $admin -or $Quiet) { return }
  $link = "$(& wsl.exe -d $Distro -u $LinuxUser --cd '~' -e bash -c "bash bawthub/deploy/install.sh open --link 2>/dev/null || curl -fsSL --proto '=https' '$Url' | bash -s -- open --link" 2>$null)".Trim()
  if ($link -notmatch '^https?://[A-Za-z0-9.:\[\]-]+(/setup#code=[A-Za-z0-9_-]+)?$') { return }
  try {
    # ShellWindows, then the desktop itself (SWC_DESKTOP = 8, SWFO_NEEDDISPATCH = 1).
    $windows = [Activator]::CreateInstance([type]::GetTypeFromCLSID([guid]'9BA05972-F6A8-11CF-A442-00A0C90A8F39'))
    $handle = 0
    $windows.FindWindowSW(0, 0, 8, [ref]$handle, 1).Document.Application.ShellExecute($link)
    Write-Host '  Opening it in your browser.'
  } catch { Write-Host '  To open it, copy the address above into your browser.' }
}
# "Help another computer" is its own small installer: it uses Docker Desktop and
# needs no BawtHub, Linux system or administrator permission here.
function Invoke-HelpAnother {
  $script = if ($PSScriptRoot) { Join-Path $PSScriptRoot 'install-helper.ps1' } else { '' }
  if (-not $script -or -not (Test-Path $script)) {
    $script = Join-Path $env:TEMP 'bawthub-install-helper.ps1'
    Save-Download "$Base/install-helper.ps1" $script 'The helper installer'
  }
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script | Out-Host
}
# Runs the same signed release's install.sh, which verifies the release before
# it changes anything. Read $LASTEXITCODE afterwards.
function Invoke-LinuxInstaller([string]$Action) {
  $ErrorActionPreference = 'Continue'  # its stderr progress is not a failure; use its exit code
  # This window opens the browser, never the Linux side of an administrator one.
  $with = 'BAWTHUB_NO_BROWSER=1 '
  if ($Quiet) { $with += 'BAWTHUB_NONINTERACTIVE=1 ' }
  # This PC's Wi-Fi/Ethernet address (the default route's), so install.sh can
  # offer the free HTTPS name: under WSL it can't tell that address apart itself.
  $lanIp = ''
  try {
    $route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction Stop | Sort-Object { $_.RouteMetric + $_.InterfaceMetric } | Select-Object -First 1
    $lanIp = (Get-NetIPAddress -InterfaceIndex $route.ifIndex -AddressFamily IPv4 -ErrorAction Stop | Select-Object -First 1).IPAddress
  } catch { $lanIp = '' }
  if ($lanIp -match '^\d+\.\d+\.\d+\.\d+$') { $with += "BAWTHUB_LAN_ADDRESS=$lanIp " }
  # Its newest log now, so an old one isn't added again when it makes none.
  $newest = 'ls -t .local/state/bawthub/install-*.log 2>/dev/null | head -n 1'
  $before = "$(Read-Linux $newest $LinuxUser)".Trim()
  # Where it says why it stopped; never what an earlier run left there.
  $script:LinuxReason = ''
  $stopFile = '.bawthub-install-stopped'
  Read-Linux "rm -f $stopFile" $LinuxUser | Out-Null
  $with += "BAWTHUB_STOP_FILE=~/$stopFile "
  Write-Log "$(Get-Date -Format 'HH:mm:ss') running the BawtHub installer: $Action"
  & wsl.exe -d $Distro -u $LinuxUser --cd '~' -e bash -c "set -o pipefail; curl -fsSL --proto '=https' '$Url' | ${with}bash -s -- $Action"
  $code = $LASTEXITCODE
  $after = "$(Read-Linux $newest $LinuxUser)".Trim()
  if ($after -and $after -ne $before) { Add-LinuxLog 'BawtHub installer' (Read-Linux "cat '$after'" $LinuxUser) }
  if ($code) {
    $script:LinuxReason = ((Read-Linux "cat $stopFile 2>/dev/null; rm -f $stopFile" $LinuxUser) -join "`n").Trim()
    if (-not $script:LinuxReason) {
      # install.sh itself ends with 1, 3 or 4; the rest here are curl's own.
      $script:LinuxReason = if ($code -in 5, 6, 7, 22, 28, 35, 56, 60) { "The BawtHub installer could not be downloaded from $Url. Check this computer's internet connection." }
        else { 'The installer stopped without reporting why. Open the install log below for details.' }
    }
  }
  $global:LASTEXITCODE = $code
}
function Show-Done {
  Write-Host 'Done. On this computer:' -ForegroundColor Green
  Write-Host "  - BawtHub runs in its own Linux system ""$Distro"" with Docker Engine$(if (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue) { ' and your NVIDIA card' })."
  $taskNobody = Test-AlwaysRunning (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)
  Write-Host "  - The startup task ""$TaskName"" $(if ($taskNobody) { 'keeps it running from boot, even with nobody signed in (administrator rights).' } else { 'starts it when you sign in to Windows, with your usual permissions.' })"
  Write-Host '  - bh works in PowerShell and Command Prompt (bh open, bh status, bh chat, bh update).'
  if ($hvFirewall -and (Test-PublicNetwork)) {
    Write-Host '  - Phones and other computers can''t reach BawtHub yet, because Windows treats this network as public.' -ForegroundColor Yellow
    Write-Host '    If it is your home or work network: Settings > Network & internet > Wi-Fi or Ethernet > your network > Private network.'
  }
  Write-Host '  To remove it later: bh uninstall'
  Show-LogPath
  # install.sh says this too, but in the administrator window, which closes.
  if ($taskNobody -and $installed -and -not $Elevated) {
    Write-Host ''
    Write-Host '  Note: BawtHub runs on this PC even with nobody signed in, and Windows gives it administrator rights for that.' -ForegroundColor Yellow
    Write-Host '  Any program you run on this PC can get administrator rights through BawtHub''s Linux system, even with'
    Write-Host '  computer access off. To start BawtHub when you sign in instead, with your usual permissions, run this'
    Write-Host '  in PowerShell:'
    Write-Host "  & ([scriptblock]::Create((irm https://github.com/$ReleaseRepo/releases/latest/download/install.ps1))) -Yes -SignInOnly"
    Write-Host '  BawtHub then runs only while you are signed in to Windows.'
  }
}

# WSL 2 runs in a small virtual machine, which needs the processor's
# virtualization switched on in the PC's firmware (BIOS/UEFI). When it is off,
# WSL fails with 0x80370102.
$VirtualizationOff = ('Virtualization is turned off in this PC''s BIOS/UEFI settings, and WSL 2 needs it. ' +
  'To turn it on: restart the PC and open its setup screen (usually by pressing Del, F2, F10 or Esc while it starts; ' +
  'or in Windows: Settings > System > Recovery > Advanced startup > Restart now > Troubleshoot > Advanced options > UEFI Firmware Settings). ' +
  'Find the setting called Intel Virtualization Technology (VT-x), or SVM Mode / AMD-V on AMD processors, usually under ' +
  'Advanced, CPU Configuration or Security. Set it to Enabled, save and exit (often F10).')
# The WSL error alone can't tell which piece is missing.
$VmCouldNotStart = ('WSL could not start its virtual machine (error 0x80370102). Two things can cause this: ' +
  '(1) Windows: open "Turn Windows features on or off" and tick Virtual Machine Platform, and if you ever turned the hypervisor off, ' +
  'run "bcdedit /set hypervisorlaunchtype auto" in an administrator window; restart. ' +
  '(2) Firmware: ' + $VirtualizationOff)
function Test-VirtualizationOff($Computer, $Processors) {
  # A running hypervisor (Hyper-V, WSL 2 already working) proves it is on, and
  # then the processor reports the firmware flag as false, so check that first.
  if ($Computer -and $Computer.HypervisorPresent) { return $false }
  $cpus = @($Processors | Where-Object { $null -ne $_ })
  if (-not $cpus.Count) { return $false }
  return [bool]($cpus | Where-Object { $_.VirtualizationFirmwareEnabled -eq $false })
}
function Test-VirtualizationError([string]$Text) {
  return $Text -match '0x80370102|HCS_E_HYPERV_NOT_INSTALLED'
}
function Get-WslConfigText {
  $path = Join-Path $env:USERPROFILE '.wslconfig'
  if (Test-Path $path) { return [IO.File]::ReadAllText($path) } else { return '' }
}

# The lines the install writes to .wslconfig. autoMemoryReclaim is from older
# installs only (it freed almost nothing while BawtHub ran); kept for uninstall.
$WslLines = @('vmIdleTimeout=-1', 'networkingMode=mirrored', 'autoMemoryReclaim=dropCache', 'hostAddressLoopback=true')
# Lines of those an install from before the record left in .wslconfig: they
# may be yours, so they are only removed when you say so.
function Get-UnrecordedWslLines {
  $path = Join-Path $env:USERPROFILE '.wslconfig'
  if ((Test-Path $WslAddedFile) -or -not (Test-Path $path)) { return @() }
  @([IO.File]::ReadAllText($path) -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $WslLines -contains $_ })
}
# Takes out the .wslconfig lines the install recorded adding (or, for an older
# install, the exact lines it writes when -RemoveWslSettings says so).
# Sections left empty go too.
function Undo-WslConfig {
  $path = Join-Path $env:USERPROFILE '.wslconfig'
  if (-not (Test-Path $path)) { return }
  $ours = if (Test-Path $WslAddedFile) { @(Get-Content $WslAddedFile | Where-Object { $_ }) }
    elseif ($RemoveWslSettings) { $WslLines } else { return }
  $kept = [Collections.Generic.List[string]]::new()
  foreach ($line in ([IO.File]::ReadAllText($path) -split "`r?`n")) {
    if ($ours -contains $line.Trim()) { continue }
    $kept.Add($line)
  }
  $out = [Collections.Generic.List[string]]::new()
  for ($n = 0; $n -lt $kept.Count; $n++) {
    if ($kept[$n].Trim() -match '^\[.+\]$') {
      $m = $n + 1
      while ($m -lt $kept.Count -and -not $kept[$m].Trim()) { $m++ }
      if ($m -ge $kept.Count -or $kept[$m].Trim() -match '^\[.+\]$') { $n = $m - 1; continue }
    }
    $out.Add($kept[$n])
  }
  $text = ($out -join "`r`n").Trim()
  if ($text) { [IO.File]::WriteAllText($path, $text + "`r`n") } else { Remove-Item $path -Force }
}

# Gives each free HTTPS name in the Linux system back to the name service
# (its scoped DELETE /v1/installs/:id), with the credential read from the
# install's identity file. Done here rather than by the install's own scripts,
# which an older install may not have. Returns the names it could not give back.
function Invoke-RetireNames {
  $ErrorActionPreference = 'Continue'
  $failed = @()
  $files = @(& wsl.exe -d $Distro -u $LinuxUser -e find "/home/$LinuxUser" -name .lan-name -type f 2>$null | Where-Object { $_ })
  # A failed search may have missed a name: treat it like a failed give-back,
  # so the caller stops (or asks for ERASE) instead of losing the credential.
  if ($LASTEXITCODE -ne 0) { return @("(could not check for a name: WSL search exited $LASTEXITCODE)") }
  foreach ($f in $files) {
    $lines = @(& wsl.exe -d $Distro -u $LinuxUser -e cat $f 2>$null)
    if ($LASTEXITCODE -ne 0) { $failed += $f; continue }
    $api = if ($lines.Count -gt 0) { $lines[0].Trim() } else { '' }
    $bearer = if ($lines.Count -gt 1) { $lines[1].Trim() } else { '' }
    $name = if ($lines.Count -gt 2) { $lines[2].Trim() } else { $f }
    if ($api -notmatch '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$' -or $bearer -notmatch '^[a-f0-9]{64}$') { $failed += $name; continue }
    $sha = [Security.Cryptography.SHA256]::Create()
    $hash = -join ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes("bawthub-lan-name:v1:$bearer")) | ForEach-Object { $_.ToString('x2') })
    $status = 0
    try {
      $r = Invoke-WebRequest -Method Delete -Uri "$api/v1/installs/i-$($hash.Substring(0, 32))" -UseBasicParsing `
        -Headers @{ Authorization = "Bearer $bearer" } -TimeoutSec 30
      $status = [int]$r.StatusCode
    } catch { if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode } }
    # 404: the service no longer knows it (already given back).
    if ($status -ne 200 -and $status -ne 404) { $failed += $name }
  }
  return $failed
}

# ── Windows bh command ──────────────────────────────────────────────────────
# bh lives inside the Linux system. A bh.cmd on the user PATH forwards to it
# (it works from PowerShell and Command Prompt alike; a .ps1 would hit the
# execution policy), except `bh uninstall`, which also has Windows parts to
# remove and so runs this script's -Uninstall from a saved copy.
# An account with no user PATH of its own returns null; [string] makes that ''.
function Get-UserPath { [string][Environment]::GetEnvironmentVariable('Path', 'User') }
function Test-PathHas([string]$PathText, [string]$Dir) {
  [bool](($PathText -split ';') | Where-Object { $_.TrimEnd('\') -ieq $Dir.TrimEnd('\') })
}
function Install-WindowsBh {
  New-Item -ItemType Directory -Force $BinDir | Out-Null
  $saved = Join-Path $BinDir 'install.ps1'
  if ($PSCommandPath) { if ($PSCommandPath -ne $saved) { Copy-Item $PSCommandPath $saved -Force } }
  else { Save-Download $SelfUrl $saved 'The BawtHub installer' }
  $cmd = @(
    '@echo off',
    'rem Written by the BawtHub installer: runs bh inside BawtHub''s WSL Linux system.',
    'if /i "%~1"=="uninstall" (',
    '  set "BAWTHUB_UNINSTALL_ARGS=%*"',
    # A full erase deletes this file's folder, and cmd would then go back to the
    # missing file and print "The system cannot find the path specified".
    # (goto) ends the batch first; cmd /c exit passes on the uninstall's result.
    '  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -Uninstall & if errorlevel 1 ((goto) 2>nul & cmd /c exit 1) else ((goto) 2>nul & cmd /c exit 0)',
    ')',
    """%SystemRoot%\System32\wsl.exe"" -d $Distro -u $LinuxUser --cd ~ -e /home/$LinuxUser/.local/bin/bh %*"
  )
  [IO.File]::WriteAllText((Join-Path $BinDir 'bh.cmd'), (($cmd -join "`r`n") + "`r`n"))
  $userPath = Get-UserPath
  if (-not (Test-PathHas $userPath $BinDir)) {
    [Environment]::SetEnvironmentVariable('Path', ((@($userPath.TrimEnd(';'), $BinDir) | Where-Object { $_ }) -join ';'), 'User')
  }
}
# Make bh usable in the window that ran the install line (irm | iex runs in it).
function Add-BhToSession {
  if ((Test-Path (Join-Path $BinDir 'bh.cmd')) -and -not (Test-PathHas $env:Path $BinDir)) {
    $env:Path = $env:Path.TrimEnd(';') + ";$BinDir"
  }
}
function Remove-WindowsBh {
  $userPath = Get-UserPath
  if ($userPath -and (Test-PathHas $userPath $BinDir)) {
    $kept = ($userPath -split ';') | Where-Object { $_ -and $_.TrimEnd('\') -ine $BinDir.TrimEnd('\') }
    [Environment]::SetEnvironmentVariable('Path', ($kept -join ';'), 'User')
  }
  # bh.cmd may be the batch file running this; it exits right after us.
  Remove-Item $Home_ -Recurse -Force -ErrorAction SilentlyContinue
}

# ── Uninstall ───────────────────────────────────────────────────────────────
# 1. In this window: the Linux installer's own uninstall (removes the
#    containers, keeps data and settings unless you pass --wipe).
# 2. Asks about the Windows parts: the startup task and firewall rule (default
#    yes), and erasing the BawtHub Linux system with all its data (only when
#    you type ERASE). 3. One administrator prompt removes what you chose.
if ($Uninstall) {
  $taskThere = [bool](Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)
  $ruleThere = [bool](Get-Command Get-NetFirewallHyperVRule -ErrorAction SilentlyContinue) -and
    [bool](Get-NetFirewallHyperVRule -Name $RuleName -ErrorAction SilentlyContinue)
  $distroThere = (Test-WslReady) -and (Test-Distro)
  if (-not $Elevated) {
    if ($distroThere -and (In-Distro 'test -e /etc/bawthub-wsl') -ne 0) {
      Stop-Install "The WSL Linux system named ""$Distro"" was not made by this installer, so it was left alone."
    }
    if ($distroThere) {
      Say 'removing BawtHub''s containers inside its Linux system...'
      $extra = @("$env:BAWTHUB_UNINSTALL_ARGS" -split '\s+' | Where-Object { $_ } | Select-Object -Skip 1)
      $ErrorActionPreference = 'Continue'
      if ((In-Distro "test -x /home/$LinuxUser/.local/bin/bh" $LinuxUser) -eq 0) {
        & wsl.exe -d $Distro -u $LinuxUser --cd '~' -e "/home/$LinuxUser/.local/bin/bh" uninstall @extra
      } elseif ((In-Distro "test -f /home/$LinuxUser/bawthub/deploy/install.sh" $LinuxUser) -eq 0) {
        & wsl.exe -d $Distro -u $LinuxUser --cd '~' -e bash "/home/$LinuxUser/bawthub/deploy/install.sh" uninstall @extra
      } else { Say 'BawtHub itself is not installed in its Linux system; nothing to remove there.' }
      if ($LASTEXITCODE -ne 0) { Write-Host '  The Linux uninstall did not finish; read its message above.' -ForegroundColor Yellow }
      $ErrorActionPreference = 'Stop'
    }
    if ($taskThere -or $ruleThere) {
      $RemoveTask = $Yes -or ((Read-Fresh "Remove the startup task ""$TaskName"" and BawtHub's firewall rule? [Y/n]") -notmatch '^(n|no)$')
    }
    if ($distroThere -and -not $Yes) {
      Write-Host ''
      Write-Host "Erase BawtHub's Linux system ""$Distro"" too? That deletes everything BawtHub kept on this PC" -ForegroundColor Yellow
      Write-Host '(chats, bots, settings, databases and its Docker images). It cannot be undone.' -ForegroundColor Yellow
      Write-Host 'This deletes local recovery keys and the default backup folder. Save your backups and recovery file separately outside this Linux system first.' -ForegroundColor Yellow
      $EraseDistro = (Read-Fresh 'Type ERASE to erase it, or press Enter to keep it') -ceq 'ERASE'
      $unrecorded = Get-UnrecordedWslLines
      if ($EraseDistro -and $unrecorded) {
        Write-Host "These WSL settings in .wslconfig may have come from BawtHub or from you: $($unrecorded -join ', ')"
        Write-Host '(They apply to every Linux system on this PC.)'
        $RemoveWslSettings = (Read-Fresh 'Remove them? [y/N]') -match '^(y|yes)$'
      }
    }
    if (-not $RemoveTask -and -not $EraseDistro) {
      Write-Host 'Done. The Linux system and the bh command were kept; run "bh install" to start BawtHub again.'
      return
    }
    if (-not (Test-Admin)) {
      Say 'Windows is asking for permission to remove the parts you chose.'
      $script = if ($PSCommandPath) { $PSCommandPath } else { Get-ScriptFile }
      $argv = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$script`"",'-Uninstall', '-Elevated', '-Owner', "`"$Me`"")
      if ($RemoveTask) { $argv += '-RemoveTask' }
      if ($EraseDistro) { $argv += '-EraseDistro' }
      if ($RemoveWslSettings) { $argv += '-RemoveWslSettings' }
      if ($Yes) { $argv += '-Unattended' }
      try { Start-Process powershell.exe -Verb RunAs -ArgumentList $argv -Wait } catch { Stop-Install 'Administrator permission was not given.' }
      if ($EraseDistro -and -not (Test-Distro)) { Write-Host 'BawtHub is removed from this PC.' -ForegroundColor Green }
      return
    }
  }
  if ($Elevated -and $Owner -ne $Me) { Stop-Install "Windows gave permission as $Me, not $Owner. Run bh uninstall from an administrator account." }
  function Remove-StartupTask {
    if (-not (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)) { return }
    Say "removing the startup task ""$TaskName""..."
    # Off first, so it can't start again between the stop and the removal.
    Disable-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Out-Null
    Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  }
  if ($RemoveTask) {
    Remove-StartupTask
    if ($ruleThere) { Say 'removing the firewall rule...'; Remove-NetFirewallHyperVRule -Name $RuleName }
  }
  if ($EraseDistro -and (Test-Distro)) {
    # Checked again here: only a Linux system this installer made is erased.
    if ((In-Distro 'test -e /etc/bawthub-wsl') -ne 0) {
      Stop-Install "The WSL Linux system named ""$Distro"" was not made by this installer, so it was left alone."
    }
    # Give the free HTTPS name back while its credential still exists (a
    # --wipe uninstall already did, and removed the identity file). If that
    # fails, stop: erasing would lose the credential needed to try again.
    $notBack = @(Invoke-RetireNames)
    if ($notBack) {
      Write-Host "  Could not give back the free HTTPS name: $($notBack -join ', ') (the name service did not answer or refused)." -ForegroundColor Yellow
      $go = (-not $Unattended) -and ((Read-Fresh 'If you erase now, the name and this computer''s network address may stay in public DNS. Erase anyway? Type ERASE, or press Enter to stop and try later') -ceq 'ERASE')
      if (-not $go) { Stop-Install 'Nothing was erased. Run bh uninstall again later to give the name back and erase.' }
    }
    Say "erasing the Linux system ""$Distro""..."
    if ((Invoke-Wsl @('--unregister', $Distro)) -ne 0) { Stop-Install "wsl --unregister $Distro failed." }
    # Nothing is left for it to start, even if you chose to keep it.
    Remove-StartupTask
    Undo-WslConfig
    # The BawtHub Avatar app (install-avatar.ps1) only talks to this BawtHub.
    $avatarUninstall = Join-Path $env:LOCALAPPDATA 'BawtHub Avatar\uninstall.exe'
    if (Test-Path $avatarUninstall) {
      Say 'removing the BawtHub Avatar app...'
      Start-Process $avatarUninstall -ArgumentList '/S' -Wait
      foreach ($d in $env:LOCALAPPDATA, $env:APPDATA) {
        Remove-Item (Join-Path $d 'com.bawthub.avatar-overlay') -Recurse -Force -ErrorAction SilentlyContinue
      }
    }
    Remove-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce' -Name 'BawtHubInstall' -ErrorAction SilentlyContinue
    Remove-Item (Join-Path $env:TEMP 'bawthub-install.ps1') -Force -ErrorAction SilentlyContinue
    Remove-WindowsBh
    Write-Host 'BawtHub is removed from this PC. WSL itself stays: other Linux systems may use it.' -ForegroundColor Green
    Write-Host 'Its WSL settings were taken out of .wslconfig; they apply once WSL restarts (wsl --shutdown).'
  } else { Write-Host 'Done.' -ForegroundColor Green }
  if ($Elevated -and -not $Unattended) { Read-Host 'Press Enter to close' | Out-Null }
  return
}

if ($AlwaysRunning -and $SignInOnly) { Stop-Install 'Choose -AlwaysRunning or -SignInOnly, not both.' }
if (-not $Elevated) { Write-Log @('', "==== BawtHub install line, $(Get-Date -Format 'yyyy-MM-dd HH:mm') ====") }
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
$virtOff = Test-VirtualizationOff (Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue) (Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue)
if ($virtOff) { Stop-Install $VirtualizationOff }

$wslReady = Test-Wsl2Runs
$haveDistro = $wslReady -and (Test-Distro)
# Checked before anything changes: only a Linux system this installer made is changed.
if ($haveDistro -and (In-Distro 'test -e /etc/bawthub-wsl') -ne 0) {
  Stop-Install "A WSL Linux system named ""$Distro"" already exists and was not made by this installer. Rename or remove it (wsl --unregister $Distro deletes everything in it), then run the install line again."
}
$haveEngine = $haveDistro -and ((In-Distro 'docker info' $LinuxUser) -eq 0)
$hasGpu = [bool](Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue)
$haveGpu = (-not $hasGpu) -or ($haveDistro -and ((In-Distro 'test -s /etc/cdi/nvidia.yaml') -eq 0))
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
# Asking for the other startup mode makes the task one to set up again.
$haveTask = (Test-StartupTask $task) -and -not ($AlwaysRunning -and -not (Test-AlwaysRunning $task)) -and -not ($SignInOnly -and (Test-AlwaysRunning $task))
$cfg = Get-WslConfigText
$netMode = if ($cfg -match '(?im)^\s*networkingMode\s*=\s*(\w+)') { $Matches[1] } else { '' }
$haveNet = $netMode -ne '' -and $cfg -match '(?im)^\s*vmIdleTimeout\s*='
# Mirrored networking alone lets the Wi-Fi reach BawtHub but not this PC itself:
# Windows opening its own address (the HTTPS name) needs hostAddressLoopback.
$haveLoopback = $cfg -match '(?im)^\s*hostAddressLoopback\s*='
$hvFirewall = [bool](Get-Command New-NetFirewallHyperVRule -ErrorAction SilentlyContinue)
$haveRule = (-not $hvFirewall) -or (Test-FirewallRule (Get-NetFirewallHyperVRule -Name $RuleName -ErrorAction SilentlyContinue))
$windowsReady = $haveDistro -and $haveEngine -and $haveGpu -and $haveTask -and $haveNet -and $haveLoopback -and $haveRule

# Already installed? Say so, and offer what makes sense then.
$found = @{ STATE = '' }
if ($haveDistro -and -not $Elevated) { $found = Get-BawtHub }
$installed = $Update -or ($found.STATE -in @('running', 'stopped', 'no-docker'))
# Asking for a startup mode already says what to do: straight to the plan.
if ($installed -and -not $Yes -and -not $AlwaysRunning -and -not $SignInOnly) {
  $first = 'Open BawtHub'
  Write-Host ''
  if ($found.STATE -eq 'running' -and $found.SETUP) {
    $first = 'Finish setup'
    Write-Host "BawtHub is installed and running, but owner setup isn't finished." -ForegroundColor Cyan
  } elseif ($found.STATE -eq 'running') { Write-Host 'BawtHub is already installed on this PC, and running.' -ForegroundColor Cyan }
  elseif ($found.STATE -eq 'stopped') {
    $first = 'Start BawtHub and open it'
    Write-Host 'BawtHub is already installed on this PC, but it is stopped.' -ForegroundColor Cyan
  } else {
    $first = ''
    Write-Host 'BawtHub is already installed on this PC, but it is not running. Update or repair can fix that.' -ForegroundColor Cyan
  }
  if ($found.ADDRESS) { Write-Host "  Address: $($found.ADDRESS)" }
  Write-Host ''
  $choices = @()
  if ($first) { $choices += $first }
  $retry = if ($found.STATE -in @('running', 'stopped')) { $found.RETRY } else { '' }
  if ($retry) { $choices += $retry }
  $choices += "Update or repair$(if (-not $windowsReady) { ' (Windows will ask for administrator permission)' })"
  $choices += 'Change settings', 'Uninstall', 'Help another computer', 'Quit'
  $i = 1; foreach ($c in $choices) { Write-Host "  $i) $c"; $i++ }
  Write-Host ''
  $answer = "$(Read-Host 'Choose [1]')".Trim()
  if (-not $answer) { $answer = '1' }
  $pick = if ($answer -match '^[1-9]$' -and [int]$answer -le $choices.Count) { $choices[[int]$answer - 1] } else { '' }
  if (-not $pick) { Write-Host "Nothing was changed. To choose, run the install line again and type 1 to $($choices.Count)."; return }
  if ($pick -eq 'Quit') { return }
  if ($pick -eq 'Help another computer') { Invoke-HelpAnother; return }
  if ($pick -eq $first) { Open-BawtHub; Add-BhToSession; return }
  if ($pick -eq $retry) { Invoke-LinuxInstaller 'configure --retry-address'; if ($LASTEXITCODE -eq 0) { Open-BawtHub }; return }
  if ($pick -eq 'Change settings') { Invoke-LinuxInstaller 'configure'; return }
  if ($pick -eq 'Uninstall') {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Get-ScriptFile) -Uninstall
    return
  }
  if ($windowsReady) {
    # Windows needs nothing, so neither a list nor administrator permission.
    Invoke-LinuxInstaller 'update'
    if ($LASTEXITCODE -ne 0) { Write-Host 'The update did not finish. Read its message above.' -ForegroundColor Yellow; return }
    try { Install-WindowsBh; Add-BhToSession } catch { Write-Host "  The Windows bh command could not be updated: $_" -ForegroundColor Yellow }
    return
  }
}
# As the plan below says. A plain "install" would keep the version it finds.
if ($installed) { $Update = $true }

# Startup mode. A new install starts BawtHub at sign-in with ordinary rights;
# running it from boot with nobody signed in needs administrator and is opt-in.
# An existing install keeps its mode, so this is only asked for a new task and
# only when someone can answer (skipped under -Yes and in the elevated window).
if (-not $Elevated -and -not $task -and -not $Yes -and -not $AlwaysRunning -and -not $SignInOnly) {
  Write-Host ''
  Write-Host 'BawtHub normally starts when you sign in to Windows and runs with your usual permissions.' -ForegroundColor Cyan
  Write-Host 'Running it like a server, on from boot with nobody signed in, needs administrator rights.'
  Write-Host 'Any program you run on this PC could then get administrator rights through BawtHub''s Linux system,'
  Write-Host 'even with computer access off. So could bots you let use this computer.'
  Write-Host 'Most people do not need that; say no unless this PC is a server.'
  $AlwaysRunning = (Read-Host 'Keep BawtHub running with nobody signed in (administrator rights)? [y/N]') -match '^\s*(y|yes)\s*$'
}

# ── 2. Say what will happen, then ask once ──────────────────────────────────
$plan = @()
if (-not $wslReady) { $plan += 'Turn on WSL 2, Windows'' built-in Linux (may need one restart; the install then carries on by itself after you sign in)' }
if (-not $haveDistro) { $plan += "Add a Linux system named ""$Distro"" just for BawtHub (Ubuntu 24.04, about 400 MB; your other Linux setups are not touched)" }
# Added by install.sh (free_wsl_cache), inside the Linux system.
if (-not $haveDistro) { $plan += 'Give memory its Linux system no longer needs back to Windows, checked every 10 minutes' }
if (-not $haveEngine) { $plan += 'Install Docker Engine inside it to run BawtHub''s containers' }
if (-not $haveGpu) { $plan += 'Let those containers use your NVIDIA graphics card (for fast voices)' }
if (-not $haveNet) { $plan += 'Keep WSL running instead of letting it sleep when idle, and share this PC''s network address with it so phones and computers on your Wi-Fi can reach BawtHub' }
if (-not $haveLoopback) { $plan += 'Let this PC open BawtHub at its own network address too, not only phones and other computers' }
if (-not $haveTask) {
  $plan += if ($AlwaysRunning -or (-not $SignInOnly -and (Test-AlwaysRunning $task))) { "Set up a Windows startup task (""$TaskName"") so BawtHub runs from boot with nobody signed in (administrator rights) and comes back if it stops" }
    else { "Set up a Windows startup task (""$TaskName"") so BawtHub starts when you sign in to Windows and comes back if it stops" }
}
if (-not $haveRule) { $plan += "Open ports $($Ports -join ', ') to your private (home or work) networks for BawtHub, not public ones" }
if (-not $haveDistro -and -not $Quiet) { $plan += 'Ask if you want a free HTTPS address. It comes from a BawtHub service that runs on Cloudflare, and you are told what that service sees before you choose' }
$plan += if ($installed) { 'Update or repair BawtHub itself. Your data and settings are kept' }
  elseif ($found.STATE -eq 'unfinished') { 'Finish installing BawtHub itself (about 12 GB in all; what was already downloaded is kept)' }
  else { 'Download and install BawtHub itself (about 12 GB; before that download it asks a few questions, such as the name for its address)' }

if (-not $Elevated) {
  Write-Host ''
  if ($found.STATE -eq 'unfinished') { Write-Host 'An earlier BawtHub install on this PC did not finish. To finish it, this will:' -ForegroundColor Cyan }
  elseif ($found.STATE -eq 'removed') { Write-Host 'BawtHub was removed from this PC; its data and settings are still here. To install it again, this will:' -ForegroundColor Cyan }
  else { Write-Host 'BawtHub will do this on this computer:' -ForegroundColor Cyan }
  $i = 1; foreach ($p in $plan) { Write-Host "  $i. $p"; $i++ }
  Write-Host "  $(if (-not $installed) { 'Needs about 20 GB free disk space. ' })Windows will ask for administrator permission once."
  Write-Host ''
  if (-not $Yes) {
    Write-Host '  To only run code tests for a BawtHub on another computer instead, type H (Help another computer).'
    $answer = Read-Host 'Continue? [Y/n/h]'
    if ("$answer".Trim() -match '^(h|help)$') { Invoke-HelpAnother; return }
    if ($answer -and $answer.Trim() -notmatch '^(y|yes)$') { Write-Host 'Nothing was changed.'; return }
  }
}

# ── 3. Administrator permission (one prompt) ────────────────────────────────
if (-not (Test-Admin)) {
  $script = Get-ScriptFile
  Remove-Item $ReasonFile -Force -ErrorAction SilentlyContinue
  Say 'Windows is asking for permission. The install continues in the new window that opens. Keep this window: it shows how to open BawtHub at the end.'
  try {
    $argv = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$script`"", '-Yes', '-Elevated', '-Starter', $PID)
    $argv += @('-Owner', "`"$Me`"")
    if ($AlwaysRunning) { $argv += '-AlwaysRunning' }
    if ($SignInOnly) { $argv += '-SignInOnly' }
    if ($Quiet) { $argv += '-Unattended' }
    if ($Update) { $argv += '-Update' }
    if ($Resume) { $argv += '-Resume' }
    # Wait for it: what to do next is shown here, not in a window that closes.
    $window = Start-Process powershell.exe -Verb RunAs -ArgumentList $argv -Wait -PassThru
  } catch { Stop-Install 'Administrator permission was not given.' }
  $code = $window.ExitCode
  Write-Host ''
  if ($code -eq 3) {
    Write-Host 'Windows needs to restart to finish turning on WSL. After the restart, sign in and the BawtHub install carries on by itself.' -ForegroundColor Yellow
  } elseif ($code) {
    $reason = if (Test-Path $ReasonFile) { [IO.File]::ReadAllText($ReasonFile) } else { 'The administrator window closed before the install finished.' }
    Remove-Item $ReasonFile -Force -ErrorAction SilentlyContinue
    Write-Host "The install did not finish: $reason" -ForegroundColor Red
    Write-Host $AgainNote
    Show-LogPath
  } else {
    Add-BhToSession
    Show-Done
    Open-BawtHub
  }
  # After a restart Windows opened this window itself, and would close it now.
  if ($Resume -and -not $Quiet) { Read-Host 'Press Enter to close' | Out-Null }
  return
}

# ── 4. WSL 2 ────────────────────────────────────────────────────────────────
if (-not $wslReady) {
  Say 'turning on WSL 2...'
  $ErrorActionPreference = 'Continue'
  $out = (& wsl.exe --install --no-distribution 2>&1 | Out-String)
  Write-Host $out.TrimEnd()
  $ErrorActionPreference = 'Stop'
  if (Test-VirtualizationError $out) { Stop-Install $VmCouldNotStart }
  if (-not (Test-Wsl2Runs)) {
    # Already resumed after a restart: another one would only repeat this.
    if ($Resume) {
      Stop-Install ('WSL is still not ready after the restart. Open "Turn Windows features on or off", tick Virtual Machine Platform and ' +
        'Windows Subsystem for Linux, and restart this PC. Then run the install line again.')
    }
    # Windows needs a restart to finish turning WSL on. Resume after sign-in.
    # Not $resume: names ignore case, and that is the -Resume switch.
    $carryOn = "powershell.exe -NoProfile -ExecutionPolicy Bypass -Command `"& ([scriptblock]::Create((irm '$SelfUrl'))) -Yes -Resume$(if ($Quiet) { ' -Unattended' })$(if ($AlwaysRunning) { ' -AlwaysRunning' })$(if ($SignInOnly) { ' -SignInOnly' })`""
    Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce' -Name 'BawtHubInstall' -Value $carryOn
    Write-Host ''
    Write-Host 'Windows needs to restart once to finish turning on WSL.' -ForegroundColor Yellow
    Write-Host 'After the restart, sign in and the BawtHub install carries on by itself.'
    if ($Quiet) { Write-Host 'Restart Windows when ready.' }
    elseif ((Read-Host 'Restart now? [Y/n]') -notmatch '^(n|no)$') { Restart-Computer -Force }
    if ($Elevated) { exit 3 }
    return
  }
}

# ── 5. Settings: stay running, shared network ───────────────────────────────
# A fresh install starts the record of added .wslconfig lines even when it adds
# none, so uninstall never mistakes lines you already had for its own.
if (-not $haveDistro -and -not (Test-Path $WslAddedFile)) {
  New-Item -ItemType Directory -Force $Home_ | Out-Null
  New-Item -ItemType File -Force $WslAddedFile | Out-Null
}
if (-not $haveNet -or -not $haveLoopback) {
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
  if ($add) { $lines.InsertRange($section + 1, [string[]]$add) }
  $expAdd = @()
  if (-not $haveLoopback) { $expAdd += 'hostAddressLoopback=true' }
  if ($expAdd) {
    $exp = -1
    for ($n = 0; $n -lt $lines.Count; $n++) { if ($lines[$n].Trim() -eq '[experimental]') { $exp = $n } }
    if ($exp -lt 0) { if ($lines.Count -and $lines[$lines.Count - 1]) { $lines.Add('') }; $lines.Add('[experimental]'); $exp = $lines.Count - 1 }
    $lines.InsertRange($exp + 1, [string[]]$expAdd)
  }
  [IO.File]::WriteAllText($path, (($lines -join "`r`n").TrimEnd() + "`r`n"))
  # Remember exactly which lines were added, so uninstall takes out only those.
  New-Item -ItemType Directory -Force $Home_ | Out-Null
  Add-Content -Path $WslAddedFile -Value ([string[]]($add + $expAdd))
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
  Save-Download "$RootfsBase/SHA256SUMS" $sumsFile 'Ubuntu''s checksum list'
  $sums = Get-Content $sumsFile
  $want = ($sums | Where-Object { $_ -match "\s\*?$([regex]::Escape($RootfsName))$" } | Select-Object -First 1) -replace '\s.*$', ''
  if (-not $want) { Stop-Install 'Could not read Ubuntu''s checksum list.' }
  if (-not (Test-Path $tar) -or (Get-FileHash $tar -Algorithm SHA256).Hash -ne $want.ToUpper()) {
    Save-Download "$RootfsBase/$RootfsName" $tar 'Ubuntu'
  }
  if ((Get-FileHash $tar -Algorithm SHA256).Hash -ne $want.ToUpper()) {
    Remove-Item $tar -Force
    Stop-Install 'The Ubuntu download did not match its checksum. Check your connection.'
  }
  Say 'setting up the Linux system...'
  $ErrorActionPreference = 'Continue'
  $out = (& wsl.exe --import $Distro $DistroDir $tar --version 2 2>&1 | Out-String)
  $code = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($code -ne 0) {
    if (Test-VirtualizationError $out) { Stop-Install $VmCouldNotStart }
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
Say 'adding the startup task...'
Set-StartupTask

# >>> linux-startup
# wsl.exe sometimes never returns while Linux starts, so every call in this step
# has a time limit (seconds).
$TryLimit = 30         # one wsl.exe call
$SignInTask = -not (Test-AlwaysRunning (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue))
$TaskWait = 60         # for the task to start Linux
$FirstWait = 120       # no answer for this long: restart the Linux system
$SecondWait = 300      # no answer for this long after that: give up
$BootLimit = 600       # answering but still starting: carry on, as Docker may be up already
# Its exit code, or -1 when it had to be stopped. -Read puts what it said in $WslSaid.
function Invoke-WslLimited([string]$Arguments, [switch]$Read) {
  $script:WslSaid = @()
  $info = New-Object Diagnostics.ProcessStartInfo 'wsl.exe', $Arguments
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  if ($Read) { $info.RedirectStandardOutput = $true; $info.StandardOutputEncoding = [Text.Encoding]::UTF8 }
  $process = [Diagnostics.Process]::Start($info)
  if ($process.WaitForExit($TryLimit * 1000)) {
    if ($Read) { $script:WslSaid = @($process.StandardOutput.ReadToEnd() -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
    return $process.ExitCode
  }
  # With its children: Windows' own wsl.exe only starts the real one.
  $ErrorActionPreference = 'Continue'
  & taskkill.exe /T /F /PID $process.Id 2>$null | Out-Null
  return -1
}
# Each Linux system on this PC and its state (Running, Stopped...; WSL never
# translates these), or $null when WSL didn't say.
function Get-LinuxState {
  $code = Invoke-WslLimited '--list --verbose' -Read
  $states = @{}
  foreach ($line in $script:WslSaid) { if ($line -match '^(?:\*\s*)?(\S+)\s+(\S+)\s+\d+$') { $states[$Matches[1]] = $Matches[2] } }
  if ($code -ne 0 -or -not $states.ContainsKey($Distro)) { return $null }
  return $states
}
# Restart the Linux system under the task, so systemd (and Docker) come up. False
# when a sign-in task didn't start it.
# Programs inside get the Windows rights of whatever started WSL's one virtual
# machine, and this administrator window did when it added the Linux system. So
# for a sign-in task all of WSL restarts, but only when WSL confirms that no other
# Linux system is running. Otherwise only BawtHub's own does.
function Restart-Distro {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  $script:OtherLinux = @()
  $states = if ($SignInTask) { Get-LinuxState }
  if ($states) { $script:OtherLinux = @($states.Keys | Where-Object { $_ -ne $Distro -and $states[$_] -ne 'Stopped' } | Sort-Object) }
  Invoke-WslLimited $(if ($states -and -not $script:OtherLinux) { '--shutdown' } else { "--terminate $Distro" }) | Out-Null
  Start-ScheduledTask -TaskName $TaskName
  if (-not $SignInTask) { return $true }
  # The task takes a few seconds. Looking inside before it has started Linux would
  # start it from this window instead, with administrator rights.
  $wait = [Diagnostics.Stopwatch]::StartNew()
  while ($wait.Elapsed.TotalSeconds -lt $TaskWait) {
    $states = Get-LinuxState
    if ($states -and $states[$Distro] -eq 'Running') { return $true }
    Start-Sleep 1
  }
  return $false
}
# False when Linux gave no answer for that many seconds. "Still starting" is an
# answer (exit 3), so a slow first boot is waited for, not restarted.
function Wait-Distro([int]$Seconds) {
  $boot = [Diagnostics.Stopwatch]::StartNew()
  $silent = [Diagnostics.Stopwatch]::StartNew()
  while ($silent.Elapsed.TotalSeconds -lt $Seconds) {
    Start-Sleep 2
    $code = Invoke-WslLimited "-d $Distro -u root -e sh -c `"systemctl is-system-running 2>/dev/null | grep -qx -e initializing -e starting && exit 3; exit 0`""
    if ($code -eq 0) { return $true }
    if ($code -eq 3) {
      if ($boot.Elapsed.TotalSeconds -ge $BootLimit) { return $true }
      $silent.Restart()
    }
  }
  return $false
}
Say 'starting the Linux system...'
$up = (Restart-Distro) -and (Wait-Distro $FirstWait)
if (-not $up) {
  Say 'the Linux system is not answering. Restarting it and trying once more; this can take 5 minutes...'
  $up = (Restart-Distro) -and (Wait-Distro $SecondWait)
}
if (-not $up) { Stop-Install 'BawtHub''s Linux system started but is not answering. Restart this PC; that usually clears it.' }
# The default task runs with ordinary rights, so the Linux system it started
# must not hold administrator rights on Windows (the always-running task is meant
# to). Measure them through init's own channel, /run/WSL/1_interop: it has the
# rights of whatever started WSL's virtual machine, which Restart-Distro leaves to
# the task. The install goes on only on a confirmed
# ordinary-rights reading: a missing channel or a failed or timed-out whoami is
# not proof of safety, so it is treated the same as a bad reading.
if ($SignInTask) {
  # Prints ADMIN (high integrity), ORDINARY (medium), or nothing (couldn't read).
  # Through WSL's /init, from a Windows folder: see device_id in install.sh.
  $measure = @'
ch=/run/WSL/1_interop; [ -e "$ch" ] || exit 0
for w in /mnt/*/Windows/System32/whoami.exe; do [ ! -e "$w" ] || break; done
cd "${w%/*}" 2>/dev/null || exit 0
g="$(WSL_INTEROP=$ch timeout 30 /init "$w" "$w" /groups </dev/null 2>/dev/null)" || exit 0
printf '%s' "$g" | grep -q S-1-16-12288 && echo ADMIN
printf '%s' "$g" | grep -q S-1-16-8192 && echo ORDINARY
'@
  function Test-StartupOrdinary {
    $r = "$(Read-Linux $measure 'root')"
    return ($r -match 'ORDINARY') -and ($r -notmatch 'ADMIN')
  }
  if (-not (Test-StartupOrdinary)) {
    # Hand the running system back to the task and read once more.
    if (-not ((Restart-Distro) -and (Wait-Distro $SecondWait) -and (Test-StartupOrdinary))) {
      if ($script:OtherLinux) {
        Stop-Install ("WSL is running with administrator rights, and BawtHub's Linux system would get them too. Save your work in $($script:OtherLinux -join ', '), " +
          'run wsl --shutdown, then run the install line again.')
      }
      Stop-Install 'BawtHub''s Linux system did not come up with ordinary (non-administrator) rights under the sign-in startup task. Restart this PC, then run the install line again.'
    }
  }
}
# <<< linux-startup

# ── 8. Docker Engine and GPU ────────────────────────────────────────────────
# Third-party output (apt, Docker, NVIDIA) goes to a log, not the console: their
# advice (Docker Desktop, rootless mode, "press Ctrl+C") does not apply here.
# Docker comes from its apt repo, not get.docker.com, whose WSL path pauses 20s.
$StepLog = '/var/log/bawthub-install-steps.log'
function Invoke-QuietStep([string]$Script) {
  $ErrorActionPreference = 'Continue'
  $wrapped = "exec >>$StepLog 2>&1`necho `"== `$(date)`"`n" + ($Script -replace "`r", '')
  # As base64: Windows PowerShell 5.1 passes a double quote to wsl.exe unescaped,
  # which cuts the script there and still exits 0. Not piped into bash, because
  # apt would read the rest of the script from stdin.
  $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($wrapped))
  & wsl.exe -d $Distro -u root -e bash -c "bash <(echo $encoded | base64 -d)"
  $code = $LASTEXITCODE
  # This step's part: from its own "== date" line on.
  Add-LinuxLog 'Linux setup step' (Read-Linux "tac $StepLog | sed '/^== /q' | tac" 'root')
  if ($code -ne 0) {
    Write-Host '  Last lines of what it did:' -ForegroundColor Yellow
    & wsl.exe -d $Distro -u root -e tail -n 15 $StepLog | Out-Host
  }
  return $code
}
if ((In-Distro 'docker info' $LinuxUser) -ne 0) {
  Say 'installing Docker Engine inside BawtHub''s Linux system. This takes a few minutes; nothing to do.'
  $docker = @"
set -e
export DEBIAN_FRONTEND=noninteractive
if ! dpkg -s docker-ce >/dev/null 2>&1; then
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL --proto '=https' https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=`$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu `$VERSION_CODENAME stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
usermod -aG docker $LinuxUser
systemctl enable --now docker
"@
  $code = Invoke-QuietStep $docker
  if ($code -ne 0 -or (In-Distro 'docker info' $LinuxUser) -ne 0) { Stop-Install 'Docker Engine did not start inside WSL.' }
}
if ($hasGpu -and (In-Distro 'test -s /etc/cdi/nvidia.yaml') -ne 0) {
  Say 'adding NVIDIA graphics card support. Nothing to do.'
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
  if ((Invoke-QuietStep $gpu) -ne 0) { Write-Host '  NVIDIA support could not be added; voices will use the CPU.' -ForegroundColor Yellow }
}

# ── 9. Firewall ─────────────────────────────────────────────────────────────
if (-not $haveRule) {
  Say "opening ports $($Ports -join ', ') to your private networks..."
  if (Get-NetFirewallHyperVRule -Name $RuleName -ErrorAction SilentlyContinue) {
    Set-NetFirewallHyperVRule -Name $RuleName -Profiles $RuleProfiles
  } else {
    New-NetFirewallHyperVRule -Name $RuleName -DisplayName 'BawtHub' -Direction Inbound -Profiles $RuleProfiles `
      -VMCreatorId $WslCreator -Protocol TCP -LocalPorts $Ports -Action Allow | Out-Null
  }
}

# ── 10. BawtHub itself ──────────────────────────────────────────────────────
Say "starting the BawtHub installer from github.com/$ReleaseRepo..."
# "install" skips its menu (the list above already said what happens); -Yes
# also answers its questions with their defaults.
Invoke-LinuxInstaller $(if ($Update) { 'update' } else { 'install' })
$rc = $LASTEXITCODE
try { Install-WindowsBh; Add-BhToSession } catch { Write-Host "  The Windows bh command could not be added: $_" -ForegroundColor Yellow }
Write-Host ''
if ($rc -ne 0) { Stop-Install $script:LinuxReason }
# The window this was started from says how to open BawtHub. If someone closed
# it, or there never was one, this window does, and stays open.
if ($Elevated -and $Starter -and (Get-Process -Id $Starter -ErrorAction SilentlyContinue)) { exit 0 }
Show-Done
Open-BawtHub -BrowserOnly
if (($Elevated -or $Resume) -and -not $Quiet) { Read-Host 'Press Enter to close' | Out-Null }
