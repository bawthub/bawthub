# BawtHub phone app (Android)

A thin native shell around the BawtHub web app. The web app stays the app: the
shell loads it from the server (`server.url`), so web releases reach the phone
without a new app build. The shell adds what a browser tab can't do:

- **Real phone calls.** A BawtHub voice call is registered with Android Telecom
  (Jetpack Core-Telecom), so the car's hands-free, headsets and the lock screen
  treat it as a call: audio routes there, music pauses, and hanging up there ends
  the BawtHub call. The call's audio stays in the WebView.
- **Assistant button.** BawtHub can be chosen as the phone's digital assistant;
  the button opens a small native sheet over whatever is on screen: Android's
  recognizer hears the question, it goes to the assistant bot as a chat message
  (`POST /api/chat`; a queued reply follows on the app event stream), and the
  reply shows and plays in the bot's voice (`POST /api/v1/audio/speech`). No web
  view; it uses the main app's sign-in cookies. Its call button continues as a
  full call with the same bot.
- **Sharing.** BawtHub, and each bot as a Direct Share entry, appears in the
  share sheet; a share opens that bot's chat with the text in the composer and
  the files attached. Long-pressing the app icon lists the same bots.
- **Notifications.** The phone registers with each server as a web push device
  (Settings › Notifications), received by the app itself. A picture a bot sends
  arrives like a picture text: its name and portrait, its line, the photo. The
  message carries only paths; the app loads the pictures with its own sign-in
  and shows the text alone when it can't. A tap opens that message.
- **Incoming calls (Android).** A push with `ringUntil` rings the phone with
  Android's own call notification: the bot's name and picture, Answer and
  Decline, the phone's ringtone and Do Not Disturb rules. In use, the phone
  shows it as a banner; locked, it fills the screen (`RingActivity.kt`), unless
  Android's switch for full-screen notifications is off for BawtHub; the bell's
  "This device" then offers to open it. Only
  Answer answers: it opens the app in a call with the bot, and a locked phone
  asks to unlock first. Declined, unanswered, too late or during another call,
  it leaves a missed call that opens the chat. Bots ring with
  `notify_user(ring=true)`.
- **Call sounds.** Short tones mark a call's progress for someone who can't
  look at the screen.
- **Music around speech.** Spoken replies outside a call pause other apps' music
  and let it resume afterwards.
- **Downloads.** A tapped download goes to the phone's Downloads, with Android's
  own notice to open it.
- **Permissions (Android).** Nothing is asked when the app opens. The first call
  or dictation asks for the microphone, and once for nearby devices (cars and
  headsets). Turning on notifications asks for those, and so does the first
  hands-free call, whose Mute and Hang up notice Android hides without them
  (`MicPermission.kt`, `pushEnable`).
- **Updates (Android).** "Update app" (long-press the icon, or Settings › Phone
  app) opens the server's download page in the browser, which installs the new
  version. The app has no install permission of its own: it is the suspected
  reason Google Play Protect blocked 1.0.57 as harmful. Not yet confirmed on a
  phone with Play Protect on.
- **Sign-in.** Identity providers refuse WebView sign-in, so a sign-in redirect
  opens the server's handoff page in Chrome's Auth Tab (RFC 8252). The person
  confirms there; Chrome returns the one-time code only to this app (checked
  against the server's `/.well-known/assetlinks.json`), and the app redeems it
  with its PKCE verifier. Chrome makes that check on port 443 only, so a server
  with another port returns the code through a `bawthub-app:` link instead. See `frontend/server/routes/shellHandoff.ts`. A sign-in
  that is closed, fails or can't start (no Chrome 137 or newer) shows
  `www/index.html` with the reason and a Sign in button; the iPhone app asks in
  an alert. A server
  behind a sign-in proxy must let `POST /api/shell/handoff/claim` and
  `GET /.well-known/assetlinks.json` through without the proxy's sign-in.

## Offering the app for download

Point `BAWTHUB_ANDROID_APK_DIR` (frontend service) at the build output directory
(as the server sees it). The build writes `app.json` there: Settings › Phone app
offers the APK, and `/.well-known/assetlinks.json` names its signing certificate.

Without a local build, a server offers the published general app instead: its
`app.json` and APK from the public release with the highest `android-app-<version>` tag (or
the bare `android-app` tag), or from `BAWTHUB_ANDROID_APP_URL` (`off` offers
nothing). The general app is built with an empty server address
(`build-apk.sh "" <out> release`) and asks for the server on first launch.
Releases are immutable, so publish each version as a new `android-app-<version>`
release (not marked latest) carrying both files, built with the general-app
keystore and a higher `BAWTHUB_APP_VERSION_CODE`.

The iPhone app has the same general build ([ios/README.md](ios/README.md)).

## Bridge contract

One Capacitor plugin, `BawtHubShell`. The web app calls Capacitor's injected
bridge directly (`frontend/src/app/nativeShell/`), checks `info().capabilities`
and falls back to browser behavior for anything missing. Changes are additive
only: add methods, events and capabilities; never change an existing meaning.

| Method | Result |
|---|---|
| `info()` | `{ shellApi, appVersion, platform, capabilities[], callSupported }` |
| `startCall({ label, handsFree?, route? })` / `endCall()` | registers or ends the phone call; `route` (`"speaker"` or `"earpiece"`, capability `startRoute`) is where it starts when no headset or car is connected |
| `callHandover()` | `{ from_page?, unsent_text?, last_response?, heard_words? }`, asked once the page's call has its mic: what the server needs to go on from the call screen's call, sent as `resumed` in the first `session.update`. Empty when this call goes on from none. After "Open app" the call screen keeps listening until `startCall`, which then keeps its phone call, sound and open mic (capability `callHandover`, iPhone) |
| `selectRoute({ id })` | `{ ok }`: asks the phone (Telecom on Android) for another audio route |
| `audioFocus({ mode: "pause" \| "duck" \| "release" })` | other apps' music around a reply |
| `takePendingAction()` | `{ action: "assist" \| "share" \| "open" \| null, bot?, muted?, url? }` that arrived before the page listened (`bot`, `muted`: of the native call or sheet it goes on from; `url`: the app path a tapped notification opens) |
| `signIn()` | starts the browser sign-in handoff |
| `takePendingShare()` | `{ bot?, text?, files?: [{ name, type, data }] }` shared into the app (data is base64) |
| `setShareTargets({ bots: [{ id, name }] })` | the per-bot Direct Share entries, most used first |
| `shareTargetUsed({ id })` | ranks a bot's share entry higher |
| `servers()` | `{ current, servers: [{ name, url }] }` (capability `servers`) |
| `setServer({ url })` | switches the app to an offered server and reloads onto it |
| `soundMode()` | `{ ringer: "normal" \| "vibrate" \| "silent", privateOutput }` (capability `soundMode`) |
| `haptic({ pattern })` | one vibration, `[off, on, off, on, …]` in ms (capability `haptic`) |
| `callStatus({ status, muted, label? })` | the ongoing-call notification's one-word state (`Listening`, `Talking`, `Muted`) and its Mute/Unmute button; `label` is the bot now on the call, shown when the call goes to another one (capability `callStatus`) |
| `pushState()` / `pushEnable()` | `{ permission: "granted" \| "denied" \| "prompt", endpoint?, topic?, ring? }`: Apple's address for this phone and the app's ID, once notifications are allowed, and its address for calls from bots (`ring`); only `pushEnable` asks (capability `push`, iPhone). On Android the call is `pushEnable({ vapid })` with the server's web push key, and the answer is an ordinary web push device, `{ permission, endpoint?, keys?: { p256dh, auth } }`, one per server; Google carries the encrypted message, and the app needs no Google project |
| `pushDisable()` | stops this server's notifications to this phone (capability `push`) |
| `pushSeen({ bots })` / `pushDecided({ approval })` | the bots whose chats the page shows now, on every change: while the app is on screen their notifications leave the shade, a new one after its banner, so the number on the app icon counts only what wasn't seen. `pushDecided` removes the notification of an approval that was decided (capability `pushSeen`, Android; the iPhone app shows no number) |
| capability `ring` | Android: a push with `ringUntil` rings this phone as an incoming call until then. The web app tells the server, which sends that to no other device. When Android keeps calls off the lock screen, `pushState()` adds `ringScreenBlocked: true` |
| `ringScreenSettings()` | opens Android's switch for that and answers when the user is back (Android 14 and later) |
| `speechFrame({ pcm, stream })` | `{ left }`: seconds until all of it is heard. Plays a piece of a spoken reply over other apps' music, which iOS turns down meanwhile; `pcm` is base64 int16 mono at 24 kHz, sent as it should play; `stream` is `live` or `saved` (capability `speechOut`, iPhone) |
| `speechHold({ on, stream })` / `speechClear({ stream })` | pauses or goes on with what hasn't been heard, or drops it (capability `speechOut`) |
| `setFullscreen({ on })` / `fullscreen()` | `{ on }`: hides or shows the status and navigation bars, the app's full screen (WebView has no page full screen) (capability `fullscreen`) |
| `download({ name, type?, url })` / `download({ name, type?, data })` | saves a file to the phone's Downloads: one from this server, fetched with the page's sign-in, or base64 `data` the page made. Resolves when it is saved (capability `download`, Android; the iPhone uses its share sheet) |
| `updateApp()` | checks for a newer build and opens its download page in the browser (capability `updateApp`, Android) |

Events: `callState { state }`, `hangupRequested { source }`, `muted { muted }`,
`muteRequested { muted, source }` (the notification's Mute button; the web call
engine applies it and answers with `callStatus`), `route { current }`,
`routes { available[] }`, `action { action, bot?, muted?, url? }`, `soundMode { ringer, privateOutput }`, `fullscreen { on }`,
`pushChanged` (Android: Google gave this phone a new address; `pushState` has it),
`openResource { url }` (a link to an uploaded file, `/api/chat/uploads/…`, that
the shell kept from loading in place of the app; the page shows it in its viewer).

Back: the shell calls `window.__bawthubBack()` first; `true` means the page
closed something on top (a menu, popup or viewer). Otherwise it goes back in the web
view's history, and at its first page sends the app to the background rather
than closing it. On iPhone, Back is a swipe in from the left edge, and at the
first page it does nothing.

A page that can't load shows `www/index.html`, which opens the server again as
soon as it answers. On iPhone a load that was only stopped (`NavigationFilter`)
isn't a failure.

On silent with no earbuds, car or headset connected, `playbackAcquire` refuses
the main app's automatic read-aloud (a reply with a turn id); replies the user
taps to hear, the assistant sheet and calls still play.

## Building

Everything builds in Docker; nothing is installed on the host.

```bash
mobile/build/build-apk.sh https://bawthub.example.com ./out debug     # debug build
mobile/build/build-apk.sh https://bawthub.example.com ./out release   # signed release
```

The server URL is fixed at build time. `BAWTHUB_APP_VERSION_NAME` and
`BAWTHUB_APP_VERSION_CODE` set the version (raise the code for each release you
install over an older one). `BAWTHUB_WEBVIEW_DEBUG=1` enables WebView debugging.
`BAWTHUB_EXTRA_SERVERS="Dev=https://dev.example.com"` (comma-separated) adds
installs the app can switch to, from Settings › Phone app or the app icon's
long-press "Switch server" shortcut; the choice is remembered. Put the same
value in `$BAWTHUB_KEYSTORE_DIR/extra-servers` to make it this install's
default, so no build leaves the switch out (`BAWTHUB_EXTRA_SERVERS=""` still
builds without it).

Release builds are signed with `$BAWTHUB_KEYSTORE_DIR` (default
`~/.config/bawthub-android`): `release.keystore` (alias `bawthub`) plus a
`keystore-password` file. Create them once and back them up; an update must be
signed with the same key or Android refuses to install it.

```bash
mkdir -p ~/.config/bawthub-android && cd ~/.config/bawthub-android
openssl rand -base64 24 > keystore-password && chmod 600 keystore-password
keytool -genkeypair -keystore release.keystore -alias bawthub -keyalg RSA -keysize 4096 \
  -validity 10000 -dname "CN=BawtHub" -storepass:file keystore-password -keypass:file keystore-password
```
