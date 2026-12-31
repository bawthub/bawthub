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
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h, int index);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowW(string cls, string title);
[DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, UIntPtr extra);
[DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] public static extern void mouse_event(uint flags, int x, int y, uint data, UIntPtr extra);
public struct Rect { public int Left, Top, Right, Bottom; }
[DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
[DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr h, int x, int y, int width, int height, bool repaint);
[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessageW(IntPtr h, uint msg, IntPtr size, System.Text.StringBuilder text);
[DllImport("user32.dll")] static extern IntPtr SendMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
[DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint msg, IntPtr w, IntPtr l);
[DllImport("user32.dll")] static extern bool SystemParametersInfoW(uint action, uint value, out int result, uint save);
public static bool ScreenSaver() { int on; return SystemParametersInfoW(0x0072, 0, out on, 0) && on != 0; }
public static void AllowScreenSaver(bool on) { int none; SystemParametersInfoW(0x0011, on ? 1u : 0u, out none, 0); }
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
function Page([string]$Js, [string]$In = '') {
  $PSNativeCommandUseErrorActionPreference = $false
  $out = node $Helper eval $Js $In 2>&1 | Out-String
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
function Place { $r = Bounds (Window $Name); "$($r.Left),$($r.Top) $($r.Right - $r.Left)x$($r.Bottom - $r.Top)" }
function SavedPlace { $p = Get-Content -Raw "$Config\window.json" | ConvertFrom-Json; "$($p.x),$($p.y) $($p.width)x$($p.height)" }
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
function Offer([string]$Setup, [string]$Signature, [string]$Version = '99.0.2') {
  @{ version = $Version; platforms = @{ 'windows-x86_64' = @{ url = "http://localhost:8377/$Setup"; signature = (Get-Content -Raw "$Dir\$Signature").Trim() } } } |
    ConvertTo-Json -Depth 5 | Set-Content "$Dir\avatar-update.json"
}
# TASK-3790: ask as the server's page would for a bot.
function Act([string]$Action, [string]$Request = [guid]::NewGuid().ToString('N'), [string]$Bot = 'example') {
  Page "return invoke('control_act', { request: '$Request', bot: '$Bot', action: $Action }).then((r) => ({ ...r, image: (r.image || '').length }))"
}
function BotControl([bool]$On) { (Page 'return invoke("control_ready")').on -eq $On }
# A screenshot's own picture, to look at what a bot would see.
function See([string]$Action) {
  $r = Page "return invoke('control_act', { request: '$([guid]::NewGuid().ToString('N'))', bot: 'example', action: $Action })"
  Check "a bot can $Action $($r.message)" ($r.status -eq 'done')
  $r | Add-Member Picture ([System.Drawing.Bitmap]::new([IO.MemoryStream]::new([Convert]::FromBase64String($r.image)))) -PassThru
}
function Press([int[]]$Keys) {
  foreach ($k in $Keys) { foreach ($up in 0, 2) { [Native.Win]::keybd_event($k, 0, $up, [UIntPtr]::Zero) }; Start-Sleep -Milliseconds 150 }
}
# Always, the fourth choice.
function AlwaysAllow {
  Page 'return invoke("control_open")' | Out-Null
  WaitFor 'the switch opens' { Page 'return !document.getElementById("start").disabled' 'control' }
  Page 'document.querySelector("[value=always]").click(); return 1' 'control' | Out-Null
  WaitFor 'all of "always" fits' { Page 'const b = document.getElementById("start").getBoundingClientRect(); return b.bottom <= innerHeight && document.documentElement.scrollHeight <= innerHeight' 'control' } 5
  Start-Sleep 1
  Shot 'always-off'
  Start-Sleep 5
  Page 'document.getElementById("start").click(); return 1' 'control' | Out-Null
  WaitFor 'always is on' { BotControl $true }
}
$RunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
function OpensAtSignIn { (Get-ItemProperty $RunKey -ErrorAction SilentlyContinue).$Name -eq "`"$App`"" }
function Seen { [Native.Win]::IsWindowVisible([Native.Win]::FindWindowW([NullString]::Value, $Name)) }
function BannerWindow { [Native.Win]::FindWindowW([NullString]::Value, 'A bot can use this computer') }
function BannerSeen { [Native.Win]::IsWindowVisible((BannerWindow)) }
# The icon's own menu, opened as Windows does on a right click: 1 Show or Hide,
# 2 Open BawtHub, 3 Let bots, 4 Stop, 5 Start with Windows, 6 About,
# 7 Check for updates, 8 Quit.
function TrayMenu([int]$Choice, [string]$File = '') {
  $h = [Native.Win]::FindWindowW('tray_icon_app', [NullString]::Value)
  Check 'the icon by the clock is there' ($h -ne [IntPtr]::Zero)
  [Native.Win]::SetCursorPos(700, 500) | Out-Null
  [Native.Win]::PostMessageW($h, 6002, [IntPtr]::Zero, [IntPtr]0x0205) | Out-Null
  Start-Sleep 1
  if ($File) { Shot $File }
  Press (@(0x28) * $Choice + 0x0D)
  Start-Sleep 1
}
function AboutSays([string]$Id) { Page "return document.getElementById('$Id').textContent" 'about' }
function CloseAbout {
  Page 'dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); return 1' 'about' | Out-Null
  WaitFor 'Esc closes About' { -not (PageOpen 'about') } 5
}
# About, then a check that can't get an answer, both from the menu.
function CheckAbout([string]$When) {
  TrayMenu 6
  WaitFor "About opens with the avatar $When" { (AboutSays 'version') -eq '99.0.1' -and (AboutSays 'server') -eq 'localhost:8443' }
  WaitFor "and has the server's version" { (AboutSays 'server-version') -eq '88.0.7' }
  Check 'without looking for updates' (-not (AboutSays 'status'))
  Check 'all of it fits' (Page 'return document.documentElement.scrollHeight <= innerHeight && document.getElementById("go").getBoundingClientRect().bottom <= innerHeight' 'about')
  Check 'it can be seen' ([Native.Win]::IsWindowVisible([Native.Win]::FindWindowW([NullString]::Value, 'About BawtHub Avatar')))
  Shot "about-$When"
  TrayMenu 7
  WaitFor 'an open About checks too' { (AboutSays 'status') -match "^Couldn't check" } 30
  CloseAbout
  TrayMenu 7
  WaitFor "the menu's check answers with the avatar $When" { (AboutSays 'status') -match "^Couldn't check" } 30
  Shot "check-$When"
  CloseAbout
}
function Restart {
  Stop-Process -Name bawthub-avatar-overlay -Force
  WaitFor 'app stopped' { -not (Running) }
  Start-Process $App
  WaitFor 'app is back' { Page 'return location.pathname === "/avatar"' }
}
function AllowBots {
  Page 'return invoke("control_open")' | Out-Null
  WaitFor 'the switch opens' { Page 'return !document.getElementById("start").disabled' 'control' }
  WaitFor 'all of it fits' { Page 'const b = document.getElementById("start").getBoundingClientRect(); return b.bottom <= innerHeight && document.documentElement.scrollHeight <= innerHeight' 'control' } 5
  Shot 'control-off'
  Start-Sleep 5
  Page 'document.getElementById("start").click(); return 1' 'control' | Out-Null
  WaitFor 'bot control is on' { (BotControl $true) -and (PageOpen 'control-banner') }
  WaitFor 'the switch closes' { -not (PageOpen 'control') } 5
  Check 'no banner while no bot is about' (-not (BannerSeen))
}
# Windows shows its list of these only to an elevated test, as on GitHub.
$Elevated = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole('Administrators')
function CheckScreenHeld([string]$When, [bool]$Held) {
  if (-not $Elevated) { Write-Host "not checked, needs an elevated test: screen held on $When"; return }
  WaitFor "screen held on ${When}: $Held" { ((powercfg /requests | Out-String) -match 'A bot is using this computer') -eq $Held } 5
}
function PageOpen([string]$In) { [bool]((Invoke-RestMethod http://127.0.0.1:9222/json) | Where-Object url -Match "/$In\.html") }
function Banner { Page 'return document.body.title' 'control-banner' }
# As a user does: aim at Stop while a bot works, and click where it was. Moving
# the mouse makes the banner say the bot is waiting, and wider.
function StopByHand([string]$When) {
  $b = Bounds (BannerWindow)
  Check "a bot is at work ($(Banner))" ((Banner) -eq 'example is using this computer' -and (BannerSeen))
  $x = $b.Right - 28; $y = $b.Top + 16
  [Native.Win]::SetCursorPos($x - 1, $y) | Out-Null
  [Native.Win]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero)
  WaitFor 'the banner says it waits' { (Banner) -eq 'example is waiting while you use the computer' } 5
  Start-Sleep 1
  $now = Bounds (BannerWindow)
  Check "Stop stays put $When ($($b.Left)-$($b.Right) to $($now.Left)-$($now.Right))" ($now.Left -lt $b.Left -and $now.Right -eq $b.Right -and $now.Top -eq $b.Top)
  Shot "stop-$($When -replace ' ', '-')"
  [Native.Win]::SetCursorPos($x, $y) | Out-Null
  foreach ($flag in 2, 4) { [Native.Win]::mouse_event($flag, 0, 0, 0, [UIntPtr]::Zero) }
  CheckStopped "Stop on the banner $When" 'stopped'
}
function CheckStopped([string]$How, [string]$Why) {
  WaitFor "$How turns it off" { BotControl $false } 5
  $r = Act '{ kind: "screenshot" }'
  Check "and the bot is told ($($r.message))" ($r.status -eq 'refused' -and -not $r.image -and $r.message -match $Why)
}
function CheckGone([bool]$Settings) {
  WaitFor 'program folder gone' { -not (Test-Path (Split-Path $App)) } 20
  Check 'app closed' (-not (Running))
  Check 'not in installed apps' (-not (Test-Path $Key))
  Check 'Start menu entry gone' (-not (Test-Path $StartMenu))
  Check 'desktop shortcut gone' (-not (Test-Path $Desktop))
  Check 'no setup registry key' (-not (Test-Path "HKCU:\Software\bawthub"))
  Check 'no autostart entry' (-not (Get-ItemProperty $RunKey).$Name)
  Check 'bots are not allowed by a later install' (-not (Test-Path "$Config\control.json"))
  Check "saved settings $(if ($Settings) { 'kept' } else { 'gone' })" ((Test-Path "$Config\servers.json") -eq $Settings)
  if (-not $Settings) { Check 'no app folders left' (-not (Test-Path $Config) -and -not (Test-Path $Data)) }
}

# The app itself, unlike its web view, wants a certificate this PC trusts.
Import-Certificate "$Dir\cert.pem" -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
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

  Write-Host '--- a bot uses this computer, only while allowed'
  Check 'off at first' (BotControl $false)
  Check 'refused while off' ((Act '{ kind: "screenshot" }').status -eq 'refused')
  foreach ($c in 'control_start', 'control_stop', 'control_shown', 'control_fit', 'about_shown', 'about_server_version', 'about_notes') {
    $no = Page "return invoke('$c', { minutes: 60, by: 0 }).then(() => null, String)"
    Check "a server's page can't call $c ($no)" $no
  }
  Page 'return invoke("control_open")' | Out-Null
  $shown = 'return document.getElementById("server").textContent'
  WaitFor 'the switch names the server' { (Page $shown 'control') -eq 'localhost:8443' }
  # What a click in the moment before the switch catches up would ask for.
  Page 'location.href = "https://127.0.0.1:8443/avatar?desktop=1"; return 1' | Out-Null
  WaitFor 'the open switch follows the avatar to another server' { (Page $shown 'control') -eq '127.0.0.1:8443' }
  $no = Page 'return window.__TAURI__.core.invoke("control_start", { minutes: 60, server: "https://localhost:8443" }).then(() => null, String)' 'control'
  Check "a yes to the old server isn't one to the new ($no)" ($no -match 'moved to another' -and (BotControl $false))
  Page 'location.href = "https://localhost:8443/avatar?desktop=1"; return 1' | Out-Null
  WaitFor 'and back' { (Page $shown 'control') -eq 'localhost:8443' }
  # The avatar moves away while a yes is still taking effect.
  Page 'document.getElementById("start").click(); return 1' 'control' | Out-Null
  Page 'location.href = "https://127.0.0.1:8443/avatar?desktop=1"; return 1' | Out-Null
  WaitFor 'the avatar is on another server' { (Page 'return location.host') -eq '127.0.0.1:8443' }
  Start-Sleep 3
  Page 'location.href = "https://localhost:8443/avatar?desktop=1"; return 1' | Out-Null
  WaitFor 'the avatar is back' { (Page 'return location.host') -eq 'localhost:8443' }
  Check 'going away and back leaves it off' ((BotControl $false) -and -not (PageOpen 'control-banner'))
  AllowBots
  Page 'location.href = "https://localhost:8443/sign-in"; return 1' | Out-Null
  WaitFor 'another page of the same server ends it' { -not (PageOpen 'control-banner') }
  Page 'location.href = "https://localhost:8443/avatar?desktop=1"; return 1' | Out-Null
  WaitFor 'the avatar is back again' { (Page 'return location.pathname') -eq '/avatar' }
  Check 'and coming back leaves it off' (BotControl $false)
  AllowBots
  # Opened last: an avatar moves to the front each time it is drawn.
  $typed = "$Dir\typed.txt"
  $target = Start-Process powershell -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSScriptRoot\target.ps1`"", "`"$typed`"" -PassThru -NoNewWindow
  WaitFor 'a window to work in' { Window 'Target' }
  Shot 'control-on'
  CheckScreenHeld 'before a bot starts' $false
  $needs = Act '{ kind: "click", x: 200, y: 420, button: "left", count: 1 }'
  Check "no clicking before looking ($($needs.message))" ($needs.status -eq 'refused')
  $front = [Native.Win]::GetForegroundWindow()
  $r = Act '{ kind: "screenshot" }'
  Check 'the banner comes without taking the keyboard' ((BannerSeen) -and [Native.Win]::GetForegroundWindow() -eq $front)
  Check "sees the screen, $($r.width)x$($r.height)" ($r.status -eq 'done' -and $r.image -gt 5000)
  $b = Bounds (Window 'Target'); $screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
  $x = [int](($b.Left + 200) * $r.width / $screen.Width); $y = [int](($b.Top + 130) * $r.height / $screen.Height)
  $r = Act "{ kind: 'click', x: $x, y: $y, button: 'left', count: 1 }"
  Check "clicks $($r.message)" ($r.status -eq 'done')
  $r = Act '{ kind: "type", text: "Hello from a bot, \u00e9\u4f60!" }'
  Check "types, and sees it change $($r.message)" ($r.status -eq 'done' -and $r.changed)
  Shot 'control-typed'
  WaitFor 'the text arrived whole' { [IO.File]::ReadAllText($typed) -eq "Hello from a bot, $([char]0xe9)$([char]0x4f60)!" } 5
  foreach ($press in 'ctrl+a', 'delete') {
    $r = Act "{ kind: 'key', text: '$press' }"
    Check "presses $press $($r.message)" ($r.status -eq 'done')
  }
  WaitFor 'keys work' { [IO.File]::ReadAllText($typed) -eq '' } 5
  $once = [guid]::NewGuid().ToString('N')
  Act '{ kind: "key", text: "z" }' $once | Out-Null
  $r = Act '{ kind: "key", text: "z" }' $once
  Check "a repeated request does nothing ($($r.message))" ($r.status -eq 'refused' -and [IO.File]::ReadAllText($typed) -eq 'z')
  Check 'its own input did not count as the user taking over' (BotControl $true)
  Check "the banner names the bot ($(Banner))" ((Banner) -eq 'example is using this computer')
  Check 'and the time left' ((Page 'return document.getElementById("more").textContent' 'control-banner') -match '^\d+ min$')
  $b = Bounds (BannerWindow)
  Check "it is small ($($b.Right - $b.Left)x$($b.Bottom - $b.Top)), and all of it fits" (($b.Right - $b.Left) -lt 260 -and ($b.Bottom - $b.Top) -le 40 -and
    (Page 'const r = document.getElementById("stop").getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight && innerWidth - document.body.getBoundingClientRect().width < 2' 'control-banner'))
  $r = Act "{ kind: 'click', x: $([int](($b.Right - 20) * $r.width / $screen.Width)), y: $([int](($b.Top + 16) * $r.height / $screen.Height)), button: 'left', count: 1 }"
  Check "a bot can't press Stop, only what is under it $($r.message)" ($r.status -eq 'done' -and (BotControl $true) -and (BannerSeen))
  CheckScreenHeld 'while a bot works' $true
  Start-Sleep 32
  Check 'and goes when the bot goes quiet' (-not (BannerSeen))
  CheckScreenHeld 'when it goes quiet' $false
  Shot 'control-idle'
  [Native.Win]::mouse_event(1, 60, 60, 0, [UIntPtr]::Zero)
  Start-Sleep 1
  Check 'the mouse is the user''s own then' (BotControl $true)
  Page 'return invoke("control_open")' | Out-Null
  WaitFor 'opened again, the switch offers Stop' { Page 'return !document.getElementById("on").hidden' 'control' }
  Shot 'control-reopened'
  $more = 'return window.__TAURI__.core.invoke("control_start", { always: true, server: "https://localhost:8443" }).then(() => null, String)'
  $no = Page $more 'control'
  Check "a bot that may already use it can't choose always ($no)" ($no -match 'already on' -and -not (Test-Path "$Config\control.json"))
  $b = Bounds (Window 'Let bots use this computer')
  [Native.Win]::SetCursorPos($b.Right - 30, $b.Top + 15) | Out-Null
  foreach ($flag in 2, 4) { [Native.Win]::mouse_event($flag, 0, 0, 0, [UIntPtr]::Zero) }
  WaitFor 'its X closes it, and control stays on' { -not (PageOpen 'control') -and (BotControl $true) } 5
  $long = 'desktop-research-assistant-west-coast-01'
  Act '{ kind: "screenshot" }' -Bot $long | Out-Null
  Check "a long name comes last ($(Banner))" ((Banner) -eq "$long is using this computer")
  CheckScreenHeld 'when a bot is back' $true
  Shot 'control-long-name'
  [Native.Win]::mouse_event(1, 60, 60, 0, [UIntPtr]::Zero)
  CheckStopped 'moving the mouse' 'took over'
  CheckScreenHeld 'after a stop' $false
  AllowBots
  Page 'return invoke("control_open")' | Out-Null
  WaitFor 'the switch opens again' { Page 'return !document.getElementById("on").hidden' 'control' }
  Act '{ kind: "screenshot" }' | Out-Null
  $no = Page "await window.__TAURI__.core.invoke('control_stop'); $more" 'control'
  Check "nor in the moment after it is stopped ($no)" ($no -match 'a moment ago' -and (BotControl $false))
  AllowBots
  foreach ($i in 1, 2) { foreach ($up in 0, 2) { [Native.Win]::keybd_event(0x1B, 0, $up, [UIntPtr]::Zero) } }
  CheckStopped 'Esc twice' 'stopped'
  AllowBots
  # Stopped halfway through typing, the rest never arrives.
  Act '{ kind: "screenshot" }' | Out-Null
  Act "{ kind: 'click', x: $x, y: $y, button: 'left', count: 1 }" | Out-Null
  Page "window.late = invoke('control_act', { request: '$([guid]::NewGuid().ToString('N'))', bot: 'example', action: { kind: 'type', text: 'a'.repeat(2000) } }); return 1" | Out-Null
  Start-Sleep -Milliseconds 300
  foreach ($up in 0, 2) { [Native.Win]::keybd_event(0x1B, 0, $up, [UIntPtr]::Zero) }
  $r = Page 'return window.late.then((r) => ({ status: r.status, image: !!r.image }))'
  $length = [IO.File]::ReadAllText($typed).Length
  Check "Esc stops it while it types (after $length of 2000)" ($r.status -eq 'refused' -and -not $r.image -and $length -gt 1 -and $length -lt 2000)
  $target | Stop-Process -Force

  Write-Host '--- always, with the avatar hidden'
  Check 'opening at sign-in is off' (-not (OpensAtSignIn))
  AlwaysAllow
  Check 'it opens at sign-in now' (OpensAtSignIn)
  Check 'no banner while no bot is about' (-not (BannerSeen))
  Shot 'always-idle'
  Press 0x1B, 0x1B
  [Native.Win]::mouse_event(1, 60, 60, 0, [UIntPtr]::Zero)
  Start-Sleep 1
  Check 'the user''s own keys and mouse leave it on' (BotControl $true)
  $r = Act '{ kind: "screenshot" }'
  Check "a bot waits for them ($($r.message))" ($r.status -eq 'refused' -and $r.message -match 'still on')
  Check "the banner says so ($(Banner))" ((Banner) -eq 'example is waiting while you use the computer' -and (BannerSeen))
  Shot 'always-waiting'
  Start-Sleep 31
  $r = Act '{ kind: "screenshot" }'
  Check "and goes on once they are done $($r.message)" ($r.status -eq 'done')
  WaitFor 'with its banner' { (Banner) -eq 'example is using this computer' -and (BannerSeen) } 5
  Shot 'always-working'
  [Native.Win]::mouse_event(1, 60, 60, 0, [UIntPtr]::Zero)
  Start-Sleep 1
  $r = Act '{ kind: "screenshot" }'
  Check 'the mouse interrupts it without turning it off' ($r.status -eq 'refused' -and (BotControl $true))

  CheckAbout 'shown'
  TrayMenu 1 'tray-menu'
  WaitFor 'the menu hides the avatar' { -not (Seen) } 5
  WaitFor 'and its page knows' { Page 'return window.wasHidden === true' } 5
  Restart
  Start-Sleep 5
  Check 'still hidden after a restart' (-not (Seen))
  WaitFor 'and bots are still allowed' { BotControl $true } 20
  Set-ItemProperty 'HKCU:\Control Panel\Desktop' 'SCRNSAVE.EXE' "$env:SystemRoot\System32\scrnsave.scr"
  [Native.Win]::AllowScreenSaver($true)
  [Native.Win]::PostMessageW([Native.Win]::GetForegroundWindow(), 0x0112, [IntPtr]0xF140, [IntPtr]::Zero) | Out-Null
  WaitFor 'a screen saver starts' { [Native.Win]::ScreenSaver() } 10
  Start-Sleep 2
  $r = Act '{ kind: "screenshot" }'
  Check "and a bot can end it $($r.message)" ($r.status -eq 'done' -and -not [Native.Win]::ScreenSaver())
  [Native.Win]::AllowScreenSaver($false)
  $ms = Page 'const t = performance.now(); for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 100)); return Math.round(performance.now() - t)'
  Check "the hidden page isn't slowed down (2 s took $ms ms)" ($ms -lt 3000)

  # A real browser page, seen only through the bot's own pictures: it turns
  # yellow at a click in its box, blue at the text, green at Enter, and is
  # red further down.
  Set-Content "$Dir\browser.html" '<!doctype html><title>Browser</title><body style="margin:0;height:4000px;background:linear-gradient(transparent 2000px,#f00 0)"><input style="position:fixed;left:40%;top:45%;width:20%;height:10%;font-size:24px"><script>const i=document.querySelector("input"),c=(v)=>document.documentElement.style.background=v;i.onfocus=()=>c("#ff0");i.oninput=()=>i.value==="hello page"&&c("#00f");i.onkeydown=(e)=>{if(e.key==="Enter")c("#0f0")}</script>'
  $edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
  # Private, or Edge signs itself in and asks about it over the page.
  function Browser { Get-Process msedge -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like 'Browser*' } }
  Start-Process $edge -ArgumentList '--inprivate', '--no-first-run', '--no-default-browser-check', '--start-maximized', "--user-data-dir=`"$Dir\edge`"", "`"--app=file:///$($Dir -replace '\\', '/')/browser.html`""
  WaitFor 'a browser opens' { Browser } 30
  Start-Sleep 4
  function Colour($Seen) { $p = $Seen.Picture.GetPixel([int]($Seen.width / 5), [int]($Seen.height / 2)); -join (@($p.R, $p.G, $p.B) | ForEach-Object { if ($_ -gt 200) { '1' } elseif ($_ -lt 55) { '0' } else { '?' } }) }
  $s = See '{ kind: "screenshot" }'
  Check "its page is seen ($(Colour $s))" ((Colour $s) -eq '111')
  $s = See "{ kind: 'click', x: $([int]($s.width / 2)), y: $([int]($s.height / 2)), button: 'left', count: 1 }"
  Shot 'browser-click'
  Check "a click in it shows ($(Colour $s))" ($s.changed -and (Colour $s) -eq '110')
  $s = See '{ kind: "type", text: "hello page" }'
  Check "so does typing ($(Colour $s))" ($s.changed -and (Colour $s) -eq '001')
  $s = See '{ kind: "key", text: "enter" }'
  Check "and Enter ($(Colour $s))" ($s.changed -and (Colour $s) -eq '010')
  $s = See '{ kind: "scroll", amount: 30 }'
  Check "and scrolling ($(Colour $s))" ($s.changed -and (Colour $s) -eq '100')
  Shot 'browser-scrolled'
  Browser | Stop-Process -Force

  Write-Host '--- stop, and the avatar comes back'
  TrayMenu 4 'tray-menu-hidden'
  CheckStopped 'Stop in the menu' 'stopped'
  Check 'it no longer opens at sign-in' (-not (OpensAtSignIn))
  Restart
  Start-Sleep 8
  Check 'a restart leaves it off, and hidden' ((BotControl $false) -and -not (Seen))
  CheckAbout 'hidden'
  Check 'About leaves the avatar hidden' (-not (Seen))
  TrayMenu 1
  WaitFor 'Show brings the avatar back' { Seen } 5
  Page 'return invoke("hide_avatar")' | Out-Null
  WaitFor 'its X hides it, and the app stays' { -not (Seen) -and (Running) } 5
  Start-Process $App
  WaitFor 'opening the app again shows it' { Seen } 10
  Start-Sleep 2
  Check 'and there is one app' (@(Get-Process bawthub-avatar-overlay).Count -eq 1)
  AlwaysAllow
  Start-Sleep 31
  Act '{ kind: "screenshot" }' | Out-Null
  Start-Sleep 1
  StopByHand 'where it appears'
  # Dragged by its text, once so far that its left end is off the screen.
  foreach ($where in 'after a drag', 'at the left edge') {
    AlwaysAllow
    Start-Sleep 31
    Act '{ kind: "screenshot" }' | Out-Null
    Start-Sleep 1
    $b = Bounds (BannerWindow)
    [Native.Win]::SetCursorPos($b.Left + 40, $b.Top + 16) | Out-Null
    [Native.Win]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero)
    WaitFor 'it grows as it waits' { (Bounds (BannerWindow)).Left -lt $b.Left } 5
    $b = Bounds (BannerWindow)
    $by = if ($where -eq 'after a drag') { -200 } else { -$b.Left - 90 }
    [Native.Win]::SetCursorPos($b.Left + 130, $b.Top + 16) | Out-Null
    [Native.Win]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep -Milliseconds 500
    foreach ($i in 1..10) { [Native.Win]::SetCursorPos([int]($b.Left + 130 + $by * $i / 10), $b.Top + 16 + 10 * $i) | Out-Null; Start-Sleep -Milliseconds 30 }
    [Native.Win]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
    Start-Sleep 1
    $to = Bounds (BannerWindow)
    Check "the banner can be dragged away ($($b.Left),$($b.Top) to $($to.Left),$($to.Top))" ($to.Left -lt $b.Left - 100 -and $to.Top -gt $b.Top + 50 -and (BotControl $true))
    Shot "dragged-$($where -replace ' ', '-')"
    Start-Sleep 31
    Act '{ kind: "screenshot" }' | Out-Null
    Start-Sleep 1
    $back = Bounds (BannerWindow)
    Check "and comes back there, all of it on the screen ($($back.Left)-$($back.Right),$($back.Top))" ($back.Top -eq $to.Top -and $back.Left -ge 0 -and ($to.Left -lt 0 -or $back.Right -eq $to.Right))
    StopByHand $where
  }
  Check 'for good' (-not (Test-Path "$Config\control.json") -and -not (OpensAtSignIn))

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

  Write-Host '--- both windows offer the same version'
  function AboutOffers([string]$V) { (AboutSays 'status') -eq "Version $V is out. You have 99.0.1." -and (AboutSays 'notes') -eq "What's new in $V" -and (AboutSays 'go') -eq 'Update' }
  function AvatarTold([string]$V, [bool]$About) { $o = Page 'return window.offer'; $o.version -eq $V -and $o.about -eq $About }
  TrayMenu 6
  WaitFor 'About shows what the avatar window found' { AboutOffers '99.0.2' }
  Check 'and the avatar window knows it does' (AvatarTold '99.0.2' $true)
  Offer 'new.exe' 'v2\setup.exe.sig' '99.0.3'
  Page 'return invoke("check_update", { manual: true })' | Out-Null
  WaitFor 'About follows a check in the avatar window' { AboutOffers '99.0.3' }
  Shot 'about-follows'
  Offer 'new.exe' 'v2\setup.exe.sig' '99.0.4'
  TrayMenu 7
  WaitFor 'a check from the menu moves About on' { AboutOffers '99.0.4' }
  Check 'and the avatar window' (AvatarTold '99.0.4' $true)
  $instead = Page 'return invoke("install_update", { version: "99.0.2" })'
  Check "a yes to an older offer installs nothing and names the new one ($instead)" ($instead -eq '99.0.4' -and (Running) -and (Version) -eq '99.0.1')
  CloseAbout
  WaitFor 'closing About hands the offer back' { AvatarTold '99.0.4' $false } 5
  # Servers up to v0.1.228: their page still shows 99.0.3, and doesn't say so.
  $why = Page 'return invoke("install_update").then(() => null, String)'
  Check "an older page's yes to an older offer installs nothing ($why)" ($why -and (Running) -and (Version) -eq '99.0.1')
  WaitFor 'and About asks about the new one' { AboutOffers '99.0.4' }
  Shot 'about-asks-again'
  CloseAbout
  Offer 'new.exe' 'v2\setup.exe.sig'
  Page 'return invoke("check_update", { manual: true })' | Out-Null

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

  Write-Host '--- moved and resized, for the update to keep'
  $was = Bounds (Window $Name)
  [Native.Win]::MoveWindow((Window $Name), 120, 60, 500, 560, $true) | Out-Null
  WaitFor 'new size and place saved' { (SavedPlace) -eq '120,60 500x560' } 20

  Write-Host '--- update from inside the app'
  Remove-Item $Desktop -ErrorAction SilentlyContinue
  TrayMenu 7
  WaitFor 'the menu finds the new version' { (AboutSays 'status') -eq 'Version 99.0.2 is out. You have 99.0.1.' -and (AboutSays 'go') -eq 'Update' }
  Shot 'about-update'
  Page 'document.getElementById("go").click(); return 1' 'about' | Out-Null
  WaitFor 'new version installed' { (Version) -eq '99.0.2' } 120
  WaitFor 'app reopened at the new version' { (PageVersion) -eq '99.0.2' }
  Check 'same BawtHub' ((Page 'return invoke("get_servers")') -contains 'https://localhost:8443')
  Check 'no leftover failure' ($null -eq (Page 'return invoke("update_status")').failed)
  Check 'a removed desktop shortcut stays removed' (-not (Test-Path $Desktop))

  WaitFor 'same size and place after the update' { (Place) -eq '120,60 500x560' } 20

  Write-Host '--- left on a screen that is gone'
  Stop-Process -Name bawthub-avatar-overlay -Force
  WaitFor 'app stopped' { -not (Running) }
  Set-Content "$Config\window.json" '{"x":9000,"y":60,"width":500,"height":560}' -NoNewline
  Start-Process $App
  WaitFor 'opens the avatar again' { (PageVersion) -eq '99.0.2' }
  $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  WaitFor 'brought back onto this screen' { (Place) -eq "$($area.Right - 500),60 500x560" } 20
  Check 'the old place still counts until it is moved' ((SavedPlace) -eq '9000,60 500x560')
  [Native.Win]::MoveWindow((Window $Name), $was.Left, $was.Top, $was.Right - $was.Left, $was.Bottom - $was.Top, $true) | Out-Null
  Start-Sleep 2

  AlwaysAllow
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
  # Not on top: it refuses the test's certificate, so it never draws an avatar.
  Check 'released app still open' (Running)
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
