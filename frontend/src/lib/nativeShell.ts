/**
 * TASK-2951: the web side of the native app shell's bridge.
 *
 * The Android (later iOS) app loads this web app and exposes one native plugin,
 * `BawtHubShell`, through Capacitor's injected bridge (`window.Capacitor`). The
 * web app doesn't bundle Capacitor: it talks to that injected bridge directly,
 * so the same build runs in a browser, an older shell and a newer one. Every
 * feature checks `capabilities` first and falls back to browser behavior.
 *
 * Contract (additive only; see mobile/README.md):
 *   info() -> { shellApi, appVersion, platform, capabilities[], callSupported }
 *   startCall({ label, handsFree?, route? }) / endCall() / selectRoute({ id })
 *   (route "speaker" | "earpiece": where the call starts; capability "startRoute")
 *   callStatus({ status, muted, label? }) (capability "callStatus": the ongoing-call notification; label: the bot now on the call)
 *   setFullscreen({ on }) -> { on }; fullscreen() -> { on } (capability "fullscreen": system bars hidden)
 *   audioFocus({ mode: "pause" | "duck" | "release" })
 *   takePendingAction() -> { action: "assist" | "open" | null, bot?, muted?, url? }  (bot and mute of the native call or sheet it goes on from)
 *   ("open": a tapped notification; url is an app path)
 *   signIn() (capability "signIn": browser sign-in handoff)
 *   takePendingShare() -> { bot?, text?, files?[] }; setShareTargets({ bots[] });
 *   shareTargetUsed({ id }) (capability "share")
 *   pushState() / pushEnable({ vapid? }) -> { permission: "granted" | "denied" | "prompt", endpoint?, topic?, ring?, keys? };
 *   pushDisable() (capability "push": only pushEnable asks permission. iPhone: an Apple address and
 *   topic, and in `ring` its address for calls, which ring on Apple's own call screen. Android: a web push address with its keys, made for the server's `vapid` key)
 *   pushEnable({ relay }) (capability "pushRelay": the App Store app. With relay true, adds the sealKey it made for
 *   this server, which pushState keeps giving until pushDisable)
 *   pushSeen({ bots[] }) / pushDecided({ approval }) (capability "pushSeen": the chats on screen now, and a
 *   decided approval; the phone removes their notifications)
 *   speechFrame({ pcm, stream }) -> { left } / speechHold({ on, stream }) / speechClear({ stream })
 *   (capability "ring": a push that says so rings as an incoming call. When Android keeps that off the lock
 *   screen, pushState() adds ringScreenBlocked: true, and ringScreenSettings() opens the switch for it)
 *   (capability "speechOut": the app plays replies over other apps' music; nativeShell/nativeSpeech.ts)
 *   download({ name, type?, url } | { name, type?, data }) (capability "download": saves a file of this server,
 *   or base64 bytes, to the phone's Downloads; nativeShell/downloads.ts)
 *   updateApp() (capability "updateApp": opens a newer build's download page in the browser; an app without
 *   it downloads and installs the build itself)
 *   (capability "outsideAi", iPhone: nothing is sent before the person allows the outside AI companies their
 *   server uses. The page asks and keeps the answer, which the app's own calls read; nativeShell/outsideAi.ts)
 * Events: callState { state }, hangupRequested { source }, muted { muted },
 *   muteRequested { muted, source } (the notification's Mute button),
 *   route { current }, routes { available[] }, action { action, bot?, muted?, url? },
 *   fullscreen { on }, pushChanged (Android: Google gave this phone a new address; pushState has it),
 *   openResource { url } (a link to an uploaded file the shell kept from
 *   replacing the app; the page shows it in its viewer)
 * Page hook: window.__bawthubBack() -> true when Back closed something (lib/ui/overlayStack.ts)
 */

export const SHELL_PLUGIN = "BawtHubShell";

export type ShellCapability = "call" | "audioFocus" | "assist" | "autoplay" | "signIn" | "share" | "servers" | "dictate" | "dictateAutoSend" | "playbackLock" | "soundMode" | "haptic" | "callStatus" | "handsFree" | "fullscreen" | "push" | "pushRelay" | "pushSeen" | "systemCall" | "startRoute" | "speechOut" | "download" | "ring" | "updateApp" | "callHandover" | "outsideAi";

export interface ShellInfo {
  shellApi: number;
  appVersion: string;
  platform: string;
  capabilities: ShellCapability[];
  callSupported: boolean;
}

export type ShellEvent =
  | "callState"
  | "hangupRequested"
  | "muted"
  | "muteRequested"
  | "route"
  | "routes"
  | "action"
  | "dictation"
  | "playbackRevoked"
  | "soundMode"
  | "openResource"
  | "pushChanged"
  | "callMic"
  | "fullscreen";

interface InjectedCapacitor {
  isNativePlatform?: () => boolean;
  isPluginAvailable?: (name: string) => boolean;
  nativePromise?: (plugin: string, method: string, options?: unknown) => Promise<unknown>;
  addListener?: (
    plugin: string,
    event: string,
    callback: (data: unknown) => void,
  ) => { remove: () => Promise<void> | void };
}

function injected(): InjectedCapacitor | null {
  if (typeof window === "undefined") return null;
  const cap = (window as unknown as { Capacitor?: InjectedCapacitor }).Capacitor;
  if (!cap?.nativePromise || !cap.addListener) return null;
  if (cap.isNativePlatform && !cap.isNativePlatform()) return null;
  if (cap.isPluginAvailable && !cap.isPluginAvailable(SHELL_PLUGIN)) return null;
  return cap;
}

/** True when this page runs inside the BawtHub app shell. */
export function inNativeShell(): boolean {
  return injected() !== null;
}

export function shellCall<T = unknown>(method: string, options?: Record<string, unknown>): Promise<T> {
  const cap = injected();
  if (!cap?.nativePromise) return Promise.reject(new Error("Not running in the BawtHub app"));
  return cap.nativePromise(SHELL_PLUGIN, method, options ?? {}) as Promise<T>;
}

export function onShellEvent<T = Record<string, unknown>>(event: ShellEvent, callback: (data: T) => void): () => void {
  const cap = injected();
  if (!cap?.addListener) return () => {};
  const handle = cap.addListener(SHELL_PLUGIN, event, (data) => callback(data as T));
  return () => {
    void handle.remove();
  };
}

let infoPromise: Promise<ShellInfo | null> | null = null;
let knownInfo: ShellInfo | null = null;

/** Shell info, cached for the page's life; null outside the app. */
export function shellInfo(): Promise<ShellInfo | null> {
  if (!inNativeShell()) return Promise.resolve(null);
  infoPromise ??= shellCall<ShellInfo>("info").then((info) => (knownInfo = info)).catch(() => null);
  return infoPromise;
}

export function hasCapability(info: ShellInfo | null, capability: ShellCapability): boolean {
  return Boolean(info?.capabilities?.includes(capability));
}

/** For code that can't wait: false until shellInfo() has answered once. */
export function shellHas(capability: ShellCapability): boolean {
  return hasCapability(knownInfo, capability);
}

/** Test hook: forget the cached info. */
export function resetShellInfoForTests(): void {
  infoPromise = null;
  knownInfo = null;
}
