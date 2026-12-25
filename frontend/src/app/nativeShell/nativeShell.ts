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
 *   startCall({ label }) / endCall() / selectRoute({ id })
 *   callStatus({ status, muted }) (capability "callStatus": the ongoing-call notification)
 *   setFullscreen({ on }) -> { on }; fullscreen() -> { on } (capability "fullscreen": system bars hidden)
 *   audioFocus({ mode: "pause" | "duck" | "release" })
 *   takePendingAction() -> { action: "assist" | "open" | null, bot?, muted?, url? }  (bot and mute of the native call or sheet it goes on from)
 *   ("open": a tapped notification; url is an app path)
 *   signIn() (capability "signIn": browser sign-in handoff)
 *   takePendingShare() -> { bot?, text?, files?[] }; setShareTargets({ bots[] });
 *   shareTargetUsed({ id }) (capability "share")
 *   pushState() / pushEnable() -> { permission: "granted" | "denied" | "prompt", endpoint?, topic? };
 *   pushDisable() (capability "push": notifications from Apple; only pushEnable asks permission)
 *   assistState() -> { state, text?, error? }; assistListen(); assistClose();
 *   assistToCall() (capability "assistSheet": only in the assistant sheet, /assist)
 * Events: callState { state }, hangupRequested { source }, muted { muted },
 *   muteRequested { muted, source } (the notification's Mute button),
 *   route { current }, routes { available[] }, action { action, bot?, muted?, url? },
 *   assistSpeech { state: "listening" | "final" | "error", text?, error? },
 *   fullscreen { on },
 *   openResource { url } (a link to an uploaded file the shell kept from
 *   replacing the app; the page shows it in its viewer)
 * Page hook: window.__bawthubBack() -> true when Back closed something (backButton.ts)
 */

export const SHELL_PLUGIN = "BawtHubShell";

export type ShellCapability = "call" | "audioFocus" | "assist" | "autoplay" | "signIn" | "share" | "assistSheet" | "servers" | "dictate" | "assistLevel" | "playbackLock" | "soundMode" | "haptic" | "callStatus" | "handsFree" | "fullscreen" | "push" | "systemCall";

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
  | "assistSpeech"
  | "dictation"
  | "assistLevel"
  | "playbackRevoked"
  | "soundMode"
  | "openResource"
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

/** Shell info, cached for the page's life; null outside the app. */
export function shellInfo(): Promise<ShellInfo | null> {
  if (!inNativeShell()) return Promise.resolve(null);
  infoPromise ??= shellCall<ShellInfo>("info").catch(() => null);
  return infoPromise;
}

export function hasCapability(info: ShellInfo | null, capability: ShellCapability): boolean {
  return Boolean(info?.capabilities?.includes(capability));
}

/** Test hook: forget the cached info. */
export function resetShellInfoForTests(): void {
  infoPromise = null;
}
