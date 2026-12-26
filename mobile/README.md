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
- **Call sounds.** Short tones mark a call's progress for someone who can't
  look at the screen.
- **Music around speech.** Spoken replies outside a call pause other apps' music
  and let it resume afterwards.
- **Sign-in.** Identity providers refuse WebView sign-in, so a sign-in redirect
  opens the server's handoff page in Chrome's Auth Tab (RFC 8252). The person
  confirms there; Chrome returns the one-time code only to this app (checked
  against the server's `/.well-known/assetlinks.json`), and the app redeems it
  with its PKCE verifier. See `frontend/server/routes/shellHandoff.ts`. A server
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

The same structure can host an iOS shell later (`npx cap add ios`); the web side
only depends on the bridge contract below.

## Bridge contract

One Capacitor plugin, `BawtHubShell`. The web app calls Capacitor's injected
bridge directly (`frontend/src/app/nativeShell/`), checks `info().capabilities`
and falls back to browser behavior for anything missing. Changes are additive
only: add methods, events and capabilities; never change an existing meaning.

| Method | Result |
|---|---|
| `info()` | `{ shellApi, appVersion, platform, capabilities[], callSupported }` |
| `startCall({ label, handsFree?, route? })` / `endCall()` | registers or ends the phone call; `route` (`"speaker"` or `"earpiece"`, capability `startRoute`) is where it starts when no headset or car is connected |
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
| `callStatus({ status, muted })` | the ongoing-call notification's one-word state (`Listening`, `Talking`, `Muted`) and its Mute/Unmute button (capability `callStatus`) |
| `pushState()` / `pushEnable()` | `{ permission: "granted" \| "denied" \| "prompt", endpoint?, topic? }`: Apple's address for this phone and the app's ID, once notifications are allowed; only `pushEnable` asks (capability `push`, iPhone) |
| `pushDisable()` | stops Apple's notifications to this phone (capability `push`) |
| `setFullscreen({ on })` / `fullscreen()` | `{ on }`: hides or shows the status and navigation bars, the app's full screen (WebView has no page full screen) (capability `fullscreen`) |

Events: `callState { state }`, `hangupRequested { source }`, `muted { muted }`,
`muteRequested { muted, source }` (the notification's Mute button; the web call
engine applies it and answers with `callStatus`), `route { current }`,
`routes { available[] }`, `action { action, bot?, muted?, url? }`, `soundMode { ringer, privateOutput }`, `fullscreen { on }`,
`openResource { url }` (a link to an uploaded file, `/api/chat/uploads/…`, that
the shell kept from loading in place of the app; the page shows it in its viewer).

Back: the shell calls `window.__bawthubBack()` first; `true` means the page
closed something on top (a menu, popup or viewer). Otherwise it goes back in the web
view's history, and at its first page sends the app to the background rather
than closing it.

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
