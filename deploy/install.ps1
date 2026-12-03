# install.ps1 - BawtHub one-line install for Windows.
#
#   irm https://github.com/bawthub/bawthub/releases/latest/download/install.ps1 | iex
#
# BawtHub runs in Linux containers. On Windows it needs:
#   - WSL 2 with a Linux distribution (Ubuntu by default: wsl --install)
#   - Docker Desktop using the WSL 2 engine, with WSL integration turned on
#     for that distribution (Settings > Resources > WSL integration)
#   - python3 inside the distribution (Ubuntu includes it)
# This script only checks those and then runs the same signed release's
# install.sh inside WSL, which downloads, verifies and installs everything
# else. It changes nothing on Windows itself. Re-running it is safe.
# The release workflow stamps the two values below; an unstamped copy
# (a source checkout) uses the latest bawthub/bawthub release.
$ReleaseRepo = ''
$ReleaseTag = ''

$ErrorActionPreference = 'Stop'
if (-not $ReleaseRepo) { $ReleaseRepo = 'bawthub/bawthub' }
if ($ReleaseTag) { $Url = "https://github.com/$ReleaseRepo/releases/download/$ReleaseTag/install.sh" }
else { $Url = "https://github.com/$ReleaseRepo/releases/latest/download/install.sh" }

function Stop-Install([string]$Message) {
  Write-Host ''
  Write-Host "Could not start: $Message" -ForegroundColor Red
  Write-Host 'Fix that, then run the install line again.'
  # A plain `throw` would close the window for `irm | iex` in some hosts; return instead.
  break
}

function Invoke-Wsl([string[]]$Arguments) {
  # wsl.exe prints UTF-16 for its own messages; read exit codes, not text.
  # Windows PowerShell 5.1 turns native stderr into a terminating error under
  # 'Stop' even with 2>$null (fresh Windows: "WSL is not installed"), so relax it here.
  $ErrorActionPreference = 'Continue'
  & wsl.exe @Arguments 2>$null | Out-Null
  return $LASTEXITCODE
}

Write-Host 'BawtHub: checking this computer...'
if (-not [Environment]::Is64BitOperatingSystem) { Stop-Install 'BawtHub needs 64-bit Windows 10 (2004 or newer) or Windows 11.' }
# Windows 11 ships a wsl.exe stub that waits for a key press to install WSL, so
# check for the WSL service (Store WSL) or LxssManager (inbox WSL) before calling it.
if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue) -or
    -not (Get-Service WSLService, LxssManager -ErrorAction SilentlyContinue)) {
  Stop-Install 'WSL is not installed. In an administrator PowerShell, run: wsl --install   then restart Windows and finish the Ubuntu setup.'
}
if ((Invoke-Wsl @('-e', 'true')) -ne 0) {
  Stop-Install 'WSL has no working Linux distribution. In an administrator PowerShell, run: wsl --install -d Ubuntu   then open Ubuntu once to create your Linux user.'
}
$toolsRc = Invoke-Wsl @('-e', 'sh', '-c', 'command -v curl >/dev/null && command -v python3 >/dev/null')
if ($toolsRc -eq -1) {
  # -1 is wsl.exe itself failing (e.g. Wsl/Service/WSAETIMEDOUT under load), not a missing tool.
  Stop-Install 'WSL stopped responding. In PowerShell, run: wsl --shutdown   then run the install line again.'
}
if ($toolsRc -ne 0) {
  Stop-Install 'Your WSL distribution needs curl and python3. Open it and run: sudo apt update && sudo apt install -y curl python3'
}
if ((Invoke-Wsl @('-e', 'docker', 'info')) -ne 0) {
  Stop-Install ('Docker is not reachable from WSL. Install and start Docker Desktop (https://docs.docker.com/desktop/setup/install/windows-install/), ' +
    'keep "Use the WSL 2 based engine" on, and turn on Settings > Resources > WSL integration for your distribution.')
}
if ((Invoke-Wsl @('-e', 'docker', 'compose', 'version')) -ne 0) {
  Stop-Install 'Docker Compose v2 is missing in WSL. Update Docker Desktop.'
}

Write-Host "BawtHub: starting the installer from github.com/$ReleaseRepo inside WSL..."
# install.sh verifies the release signature before it changes anything.
$ErrorActionPreference = 'Continue'  # the installer's stderr progress is not a failure; use its exit code
& wsl.exe -e bash -c "set -o pipefail; curl -fsSL --proto '=https' '$Url' | bash"
if ($LASTEXITCODE -ne 0) {
  Write-Host ''
  Write-Host 'The installer stopped. Read its message above; its log is in WSL under ~/.local/state/bawthub/.' -ForegroundColor Yellow
}
