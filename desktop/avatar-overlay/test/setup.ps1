# TASK-3803: installs, upgrades, updates and removes the real app on a
# throwaway Windows machine (the desktop-avatar-overlay workflow). It changes
# the current user's install, so never run it on a PC someone uses.
#   $Dir: v1\ and v2\ (test builds 99.0.1 and 99.0.2, each setup.exe + setup.exe.sig),
#         released.exe (the newest public setup), cert.pem, key.pem
param([Parameter(Mandatory)][string]$Dir, [Parameter(Mandatory)][string]$Shots)
$ErrorActionPreference = 'Stop'
if (-not $env:CI) { throw 'Only for a throwaway CI machine.' }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace Native -Name Win -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
[DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int index);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
public struct Rect { public int Left, Top, Right, Bottom; }
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr h, uint msg, IntPtr size, System.Text.StringBuilder text);
[DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
delegate bool Each(IntPtr h, IntPtr l);
[DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each each, IntPtr l);
// The visible control with this label, at any depth ("&" marks a shortcut key).
public static IntPtr Labelled(IntPtr window, string label) {
  IntPtr found = IntPtr.Zero;
  EnumChildWindows(window, (h, l) => {
    var text = new System.Text.StringBuilder(512);
    SendMessageW(h, 0x000D, (IntPtr)text.Capacity, text); // WM_GETTEXT
    if (!IsWindowVisible(h) || text.ToString().Replace("&", "") != label) return true;
    found = h; return false;
  }, IntPtr.Zero);
  return found;
}
public static bool IsChecked(IntPtr h) { return SendMessageW(h, 0x00F0, IntPtr.Zero, IntPtr.Zero) == (IntPtr)1; } // BM_GETCHECK
'@
New-Item -ItemType Directory -Force $Shots | Out-Null

$Name = 'BawtHub Avatar'
$App = "$env:LOCALAPPDATA\$Name\bawthub-avatar-overlay.exe"
$Uninstall = "$env:LOCALAPPDATA\$Name\uninstall.exe"
$Key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\$Name"
$Config = "$env:APPDATA\com.bawthub.avatar-overlay"
$Data = "$env:LOCALAPPDATA\com.bawthub.avatar-overlay"
$StartMenu = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\$Name.lnk"
$Desktop = "$([Environment]::GetFolderPath('Desktop'))\$Name.lnk"
$Helper = "$PSScriptRoot\server.mjs"

function Check([string]$What, $Ok) {
  if (-not $Ok) { Shot 'failed'; throw "FAILED: $What" }
  Write-Host "ok: $What"
}
function WaitFor([string]$What, [scriptblock]$Test, [int]$Seconds = 60) {
  $end = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $end) {
    $why = ''
    try { if (& $Test) { Write-Host "ok: $What"; return } } catch { $why = " ($_)" }
    Start-Sleep -Milliseconds 500
  }
  Check "$What$why" $false
}
function Shot([string]$File) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)
  $bmp.Save("$Shots\$File.png"); $g.Dispose(); $bmp.Dispose()
}
function Page([string]$Js) {
  $PSNativeCommandUseErrorActionPreference = $false
  $out = node $Helper eval $Js 2>&1 | Out-String
  if ($LASTEXITCODE) { throw $out.Trim() }
  $out | ConvertFrom-Json
}
function Run([string]$Exe, [string[]]$Arguments) {
  $p = Start-Process $Exe -ArgumentList $Arguments -Wait -PassThru
  Check "$(Split-Path $Exe -Leaf) $Arguments exits 0" ($p.ExitCode -eq 0)
}
function Version { (Get-ItemProperty $Key).DisplayVersion }
function Running { [bool](Get-Process bawthub-avatar-overlay -ErrorAction SilentlyContinue) }
function PageVersion { (Page 'return invoke("update_status")').version }
function Keys([string]$Title, [string]$Send) {
  WaitFor "window: $Title" { (New-Object -ComObject WScript.Shell).AppActivate($Title) }
  Start-Sleep 1
  [System.Windows.Forms.SendKeys]::SendWait($Send)
  Start-Sleep 2
}
# Setup's own titles end in a space.
function Titled([string]$Title) { Get-Process | Where-Object { $_.MainWindowTitle.Trim() -eq $Title } }
function Window([string]$Title) {
  $h = (Titled $Title | Select-Object -First 1).MainWindowHandle
  if (-not $h) { throw "no window: $Title" }
  $h
}
function Bounds($Handle) { $r = New-Object Native.Win+Rect; [Native.Win]::GetWindowRect($Handle, [ref]$r) | Out-Null; $r }
# They overlap, and the avatar comes later in front-to-back order.
function InFront([string]$Title) {
  $h = Window $Title; $avatar = Window $Name
  $a = Bounds $h; $b = Bounds $avatar
  if ($a.Left -ge $b.Right -or $b.Left -ge $a.Right -or $a.Top -ge $b.Bottom -or $b.Top -ge $a.Bottom) { throw "$Title does not overlap the avatar" }
  while ($h -ne [IntPtr]::Zero) { $h = [Native.Win]::GetWindow($h, 2); if ($h -eq $avatar) { return $true } }
  $false
}
function Control([string]$Title, [string]$Label) {
  $c = [Native.Win]::Labelled((Window $Title), $Label)
  if ($c -eq [IntPtr]::Zero) { throw "no control: $Label" }
  $c
}
# A real mouse click, so anything lying over the control gets it instead.
function Click([string]$Title, [string]$Label) {
  $r = Bounds (Control $Title $Label)
  [Native.Win]::SetCursorPos($r.Left + 8, [int](($r.Top + $r.Bottom) / 2)) | Out-Null
  Start-Sleep -Milliseconds 500
  [Native.Win]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  [Native.Win]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep 1
}
function Chosen([string]$Label) { [Native.Win]::IsChecked((Control "$Name Setup" $Label)) }
function Ticked([string]$Label) { [Native.Win]::IsChecked((Control "$Name Uninstall" $Label)) }
function CheckAvatarStays {
  Check 'avatar still open and on top' ((Running) -and ([Native.Win]::GetWindowLong((Window $Name), -20) -band 8))
}
function Offer([string]$Setup, [string]$Signature) {
  @{ version = '99.0.2'; platforms = @{ 'windows-x86_64' = @{ url = "http://localhost:8377/$Setup"; signature = (Get-Content -Raw "$Dir\$Signature").Trim() } } } |
    ConvertTo-Json -Depth 5 | Set-Content "$Dir\avatar-update.json"
}
function CheckGone([bool]$Settings) {
  WaitFor 'program folder gone' { -not (Test-Path (Split-Path $App)) } 20
  Check 'app closed' (-not (Running))
  Check 'not in installed apps' (-not (Test-Path $Key))
  Check 'Start menu entry gone' (-not (Test-Path $StartMenu))
  Check 'desktop shortcut gone' (-not (Test-Path $Desktop))
  Check 'no setup registry key' (-not (Test-Path "HKCU:\Software\bawthub"))
  Check 'no autostart entry' (-not (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run').$Name)
  Check "saved settings $(if ($Settings) { 'kept' } else { 'gone' })" ((Test-Path "$Config\servers.json") -eq $Settings)
  if (-not $Settings) { Check 'no app folders left' (-not (Test-Path $Config) -and -not (Test-Path $Data)) }
}

$server = Start-Process node -ArgumentList "`"$Helper`"", 'serve', "`"$Dir`"" -PassThru -NoNewWindow
try {
  Write-Host '--- first install, by hand'
  $setup = Start-Process "$Dir\v1\setup.exe" -PassThru
  Keys "$Name Setup" ''
  Shot 'setup-1-welcome'
  Keys "$Name Setup" '{ENTER}'; Shot 'setup-2-folder'
  Keys "$Name Setup" '{ENTER}'; Shot 'setup-3-start-menu-or-install'
  WaitFor 'program installed' { (Test-Path $App) -and (Test-Path $Key) } 120
  Start-Sleep 3
  Keys "$Name Setup" '{ENTER}'; Shot 'setup-4-finish'
  if (-not $setup.HasExited) { Keys "$Name Setup" '{ENTER}' }
  WaitFor 'setup closed' { $setup.HasExited }
  $k = Get-ItemProperty $Key
  Check "listed as $($k.DisplayName) $($k.DisplayVersion) by $($k.Publisher)" ($k.DisplayName -eq $Name -and $k.DisplayVersion -eq '99.0.1' -and $k.Publisher -eq 'BawtHub')
  Check 'listed with its icon' ($k.DisplayIcon.Trim('"') -eq $App)
  Check 'program carries its version' ((Get-Item $App).VersionInfo.ProductVersion -eq '99.0.1')
  Check 'Start menu entry' (Test-Path $StartMenu)

  Write-Host '--- first open asks for the address'
  if (-not (Running)) { Start-Process $App }
  WaitFor 'address page' { Page 'return !document.querySelector("main").hidden' }
  Shot 'first-open'
  $type = 'const a = document.getElementById("address"); a.value = "{0}"; document.getElementById("connect").click();'
  Page $type.Replace('{0}', 'localhost:9') | Out-Null
  WaitFor 'a wrong address is caught' { (Page 'return document.getElementById("error").textContent') -match 'localhost:9 isn.t answering' }
  Shot 'first-open-wrong-address'
  Page $type.Replace('{0}', 'localhost:8443') | Out-Null
  WaitFor 'the BawtHub page opens' { (Page 'return location.href') -eq 'https://localhost:8443/avatar?desktop=1' }
  $no = Page 'return invoke("server_answers", { url: "localhost:8443" }).then(() => null, String)'
  Check "a server's page can't test addresses ($no)" $no
  Check 'page sees the version' ((PageVersion) -eq '99.0.1')

  Write-Host '--- check for updates'
  Check 'a failed check is an error only when asked for' ($null -ne (Page 'return invoke("check_update", { manual: true }).then(() => null, String)'))
  Copy-Item "$Dir\v2\setup.exe" "$Dir\new.exe"
  Copy-Item "$Dir\v1\setup.exe" "$Dir\wrong.exe"
  Offer 'wrong.exe' 'v2\setup.exe.sig'
  Check 'newer version offered' ((Page 'return invoke("check_update", { manual: true })') -eq '99.0.2')
  $why = Page 'return invoke("install_update").then(() => null, String)'
  Check "a setup that doesn't match its signature is refused ($why)" $why
  Offer 'wrong.exe' 'v1\setup.exe.sig'
  Page 'return invoke("check_update", { manual: true })' | Out-Null
  $why = Page 'return invoke("install_update").then(() => null, String)'
  Check "an older signed setup passed off as newer is refused ($why)" $why
  Check 'still on the old version, still open' ((Running) -and (PageVersion) -eq '99.0.1' -and (Version) -eq '99.0.1')
  Offer 'new.exe' 'v2\setup.exe.sig'
  Page 'return invoke("check_update", { manual: true })' | Out-Null
  Page 'return invoke("skip_update", { version: "99.0.2" })' | Out-Null
  Check 'Later hides it' ($null -eq (Page 'return invoke("check_update", { manual: false })'))
  Check 'Check now still finds it' ((Page 'return invoke("check_update", { manual: true })') -eq '99.0.2')

  Write-Host '--- an install that cannot finish'
  icacls $App /deny "$($env:USERNAME):(W,D)" | Out-Null
  Page 'invoke("install_update"); return 1' | Out-Null
  WaitFor 'app closed for the update' { -not (Running) }
  Start-Sleep 5
  Shot 'update-blocked'
  Keys "$Name Setup" '%a'
  Shot 'update-blocked-2'
  icacls $App /remove:d $env:USERNAME | Out-Null
  # Setup stays on "Installation Aborted" with the reason; Cancel closes it.
  Keys "$Name Setup" '{ENTER}'
  WaitFor 'old version reopened and says so' { $s = Page 'return invoke("update_status")'; $s.version -eq '99.0.1' -and $s.failed -eq '99.0.2' }
  Titled "$Name Setup" | Stop-Process -Force

  Write-Host '--- update from inside the app'
  Remove-Item $Desktop -ErrorAction SilentlyContinue
  Page 'invoke("install_update"); return 1' | Out-Null
  WaitFor 'new version installed' { (Version) -eq '99.0.2' } 120
  WaitFor 'app reopened at the new version' { (PageVersion) -eq '99.0.2' }
  Check 'same BawtHub' ((Page 'return invoke("get_servers")') -contains 'https://localhost:8443')
  Check 'no leftover failure' ($null -eq (Page 'return invoke("update_status")').failed)
  Check 'a removed desktop shortcut stays removed' (-not (Test-Path $Desktop))

  Write-Host '--- uninstall by hand, removing settings, while open'
  $forget = 'Also remove my saved settings and sign-in'
  Start-Process $Uninstall
  WaitFor 'uninstall opens in front of the avatar' { InFront "$Name Uninstall" }
  Start-Sleep 2
  Shot 'uninstall-1-confirm'
  Check 'settings are kept unless asked' (-not (Ticked $forget))
  Click "$Name Uninstall" $forget
  Check 'the box can be ticked' (Ticked $forget)
  Check 'uninstall still in front' (InFront "$Name Uninstall")
  Shot 'uninstall-2-ticked'
  Click "$Name Uninstall" 'Cancel'
  WaitFor 'uninstall cancelled' { -not (Titled "$Name Uninstall") }
  CheckAvatarStays
  Check 'nothing removed' ((PageVersion) -eq '99.0.2' -and (Test-Path "$Config\servers.json"))
  Start-Process $Uninstall
  WaitFor 'uninstall opens again' { InFront "$Name Uninstall" }
  Start-Sleep 2
  Click "$Name Uninstall" $forget
  Check 'ticked again' (Ticked $forget)
  Click "$Name Uninstall" 'Uninstall'
  Shot 'uninstall-3-app-open'
  # OK to "BawtHub Avatar is open. Click OK to close it and continue."
  [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
  WaitFor 'app closed by uninstall' { -not (Running) }
  WaitFor 'settings removed' { -not (Test-Path $Config) -and -not (Test-Path $Data) }
  Start-Sleep 2
  Shot 'uninstall-4-done'
  Keys "$Name Uninstall" '{ENTER}'
  CheckGone $false

  Write-Host '--- upgrade the released version while it is open'
  Run "$Dir\released.exe" '/S'
  $released = Version
  New-Item -ItemType Directory -Force $Config | Out-Null
  Set-Content "$Config\servers.json" '{"recent":["https://localhost:8443"]}' -NoNewline
  Start-Process $App
  WaitFor "released $released open" { Running }
  Start-Sleep 5
  $setup = Start-Process "$Dir\v1\setup.exe" -PassThru
  WaitFor 'setup opens in front of the released avatar' { InFront "$Name Setup" }
  Keys "$Name Setup" '{ENTER}'; Shot 'upgrade-choice'
  $update = 'Update it (keeps your settings and sign-in)'; $remove = 'Remove it first, then install'
  Check 'updating is already chosen' (Chosen $update)
  Click "$Name Setup" $remove
  Check 'the other choice can be picked' ((Chosen $remove) -and -not (Chosen $update))
  Check 'setup still in front' (InFront "$Name Setup")
  Shot 'upgrade-choice-changed'
  Click "$Name Setup" $update
  Check 'and picked back' (Chosen $update)
  Click "$Name Setup" 'Cancel'
  WaitFor 'setup cancelled' { $setup.HasExited }
  CheckAvatarStays
  Check 'nothing changed' ((Version) -eq $released)
  Run "$Dir\v1\setup.exe" '/S'
  Check "upgraded from $released" ((Version) -eq '99.0.1')
  Check 'old copy was closed' (-not (Running))
  Check 'one entry in installed apps' (@(Get-ChildItem (Split-Path $Key) | Where-Object { $_.GetValue('DisplayName') -eq $Name }).Count -eq 1)
  Start-Process $App
  WaitFor 'opens the saved BawtHub' { (Page 'return location.href') -eq 'https://localhost:8443/avatar?desktop=1' }

  Write-Host '--- uninstall, keeping settings, while open'
  Run $Uninstall '/S'
  CheckGone $true
  Write-Host 'All setup checks passed.'
} finally {
  Stop-Process $server -Force -ErrorAction SilentlyContinue
}
