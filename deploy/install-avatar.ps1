# install-avatar.ps1 - BawtHub desktop avatar for Windows (optional).
#
#   irm https://github.com/bawthub/bawthub/releases/latest/download/install-avatar.ps1 | iex
#
# Installs the BawtHub Avatar app: your bot sitting on the Windows desktop,
# connected to your BawtHub. It is separate from the BawtHub install itself
# (install.ps1) and changes nothing else. To point it at your BawtHub on first
# run, set its address before the line above:
#
#   $env:BAWTHUB_URL = 'https://bawthub.example.com'
#
# Otherwise the avatar asks for it when it first opens.
# The release workflow stamps the two values below; an unstamped copy uses the
# latest bawthub/bawthub release.
$ReleaseRepo = ''
$ReleaseTag = ''

$ErrorActionPreference = 'Stop'
if (-not $ReleaseRepo) { $ReleaseRepo = 'bawthub/bawthub' }
if ($ReleaseTag) { $Base = "https://github.com/$ReleaseRepo/releases/download/$ReleaseTag" }
else { $Base = "https://github.com/$ReleaseRepo/releases/latest/download" }
$Setup = 'BawtHub-Avatar-Setup.exe'

function Stop-Install([string]$Message) {
  Write-Host ''
  Write-Host "Could not install the avatar: $Message" -ForegroundColor Red
  break
}

if (-not [Environment]::Is64BitOperatingSystem) { Stop-Install 'it needs 64-bit Windows 10 or 11.' }

$dir = Join-Path $env:TEMP ('bawthub-avatar-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir | Out-Null
$exe = Join-Path $dir $Setup
Write-Host "BawtHub: downloading the avatar from github.com/$ReleaseRepo..."
try {
  $ProgressPreference = 'SilentlyContinue'  # the progress bar makes Invoke-WebRequest very slow on 5.1
  Invoke-WebRequest -UseBasicParsing -Uri "$Base/$Setup" -OutFile $exe
  $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$Base/avatar-overlay.SHA256SUMS").Content
  if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
} catch { Stop-Install "the download failed ($($_.Exception.Message))." }

$want = $null
foreach ($line in ($sums -split "`n")) {
  if ($line -match "^([0-9a-f]{64})\s+\*?$([regex]::Escape($Setup))\s*$") { $want = $Matches[1] }
}
if (-not $want) { Stop-Install 'the release has no checksum for the avatar installer.' }
$got = (Get-FileHash -Algorithm SHA256 -Path $exe).Hash.ToLower()
if ($got -ne $want) { Stop-Install 'the downloaded installer does not match the release checksum. Run the line again.' }

# The app opens the server in servers.json, or asks; seed it only when none is saved.
if ($env:BAWTHUB_URL) {
  $url = $env:BAWTHUB_URL.Trim().TrimEnd('/')
  if ($url -notmatch '^[a-z]+://') { $url = "https://$url" }
  if ($url -notmatch '^https://[^/\s]+$') { Stop-Install 'BAWTHUB_URL must be an https address, like https://bawthub.example.com' }
  $cfg = Join-Path $env:APPDATA 'com.bawthub.avatar-overlay'
  $file = Join-Path $cfg 'servers.json'
  if (-not (Test-Path $file)) {
    New-Item -ItemType Directory -Force -Path $cfg | Out-Null
    [IO.File]::WriteAllText($file, (@{ recent = @($url) } | ConvertTo-Json -Compress))
  }
}

Write-Host 'BawtHub: installing the avatar (Windows may ask you to confirm)...'
# /S is the NSIS silent install; it installs for this user and adds a Start menu entry.
$p = Start-Process -FilePath $exe -ArgumentList '/S' -Wait -PassThru
Remove-Item -Recurse -Force $dir -ErrorAction SilentlyContinue
if ($p.ExitCode -ne 0) { Stop-Install "the installer exited with code $($p.ExitCode)." }
$app = Join-Path $env:LOCALAPPDATA 'BawtHub Avatar\bawthub-avatar-overlay.exe'
if (Test-Path $app) { Start-Process -FilePath $app }
Write-Host 'BawtHub: the avatar is installed. Start it any time from the Start menu (BawtHub Avatar).'
