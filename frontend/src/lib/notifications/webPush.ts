/**
 * This device's web push subscription (TASK-2812).
 *
 * The app's one service worker (public/share-target-sw.js) shows pushes and
 * opens their link on tap. Here: whether this browser can take pushes, and
 * enabling/disabling them for this device against
 * /api/notifications/web-push/*.
 *
 * Inside the phone app the pushes go to the app instead: through Apple on an
 * iPhone (TASK-4005), as web push the app itself receives on Android (TASK-4260).
 * The app asks permission and names the phone's address; saving, testing and
 * turning off go through the same routes.
 */
import { useAppStore } from "@/lib/useAppStore";
import { RequestError } from "@/lib/requestError";
import { hasCapability, inNativeShell, shellCall, shellInfo } from "@/lib/nativeShell";

const BASE = "/api/notifications/web-push";

export type PushSupport =
  | "supported"
  /** iPhone/iPad in a browser tab: push needs the Home Screen app (iOS 16.4+). */
  | "needs-home-screen"
  | "unsupported";

export interface PushEnv {
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  userAgent: string;
  maxTouchPoints: number;
  standalone: boolean;
}

export function currentPushEnv(): PushEnv {
  const nav = typeof navigator === "undefined" ? undefined : navigator;
  const win = typeof window === "undefined" ? undefined : window;
  return {
    hasServiceWorker: !!nav && "serviceWorker" in nav,
    hasPushManager: !!win && "PushManager" in win,
    hasNotification: !!win && "Notification" in win,
    userAgent: nav?.userAgent ?? "",
    maxTouchPoints: nav?.maxTouchPoints ?? 0,
    standalone: !!win && (win.matchMedia?.("(display-mode: standalone)").matches
      || (nav as Navigator & { standalone?: boolean } | undefined)?.standalone === true),
  };
}

export function isAppleMobile(env: Pick<PushEnv, "userAgent" | "maxTouchPoints">): boolean {
  // iPadOS reports a Mac user agent; touch points tell them apart.
  return /iPhone|iPad|iPod/.test(env.userAgent)
    || (/Macintosh/.test(env.userAgent) && env.maxTouchPoints > 1);
}

export function pushSupport(env: PushEnv): PushSupport {
  if (env.hasServiceWorker && env.hasPushManager && env.hasNotification) return "supported";
  if (isAppleMobile(env) && !env.standalone) return "needs-home-screen";
  return "unsupported";
}

/** What turning a device off needs; a browser's PushSubscription fits. */
export type DeviceSubscription = Pick<PushSubscription, "endpoint" | "unsubscribe">;

export type DevicePush =
  /** ringScreenBlocked: Android keeps bots' calls off this phone's lock screen. */
  /** relay: they go through this BawtHub service, which the person agreed to. */
  | { state: "on"; subscription: DeviceSubscription; ringScreenBlocked?: boolean; relay?: string }
  | { state: "off" | "blocked" | "needs-home-screen" | "unsupported" | "app-unsupported" }
  /** subscription, here and below: the server still has this phone, which can be turned off all the same. */
  | { state: "app-blocked"; subscription?: DeviceSubscription }
  /** The server has no Apple key; the App Store app can use this BawtHub service, once the person agrees. */
  | { state: "relay-off"; relay: string }
  /** The server has no Apple key yet; only its owner can add one. */
  | { state: "app-needs-key"; owner: boolean; subscription?: DeviceSubscription };

/** The app's answer to `pushState` and `pushEnable`. */
interface AppPush {
  permission: "granted" | "denied" | "prompt";
  /** This phone's address, once it is registered. */
  endpoint?: string;
  /** iPhone: the app's bundle ID. */
  topic?: string;
  /** iPhone: its address for calls, from an app that can ring. */
  ring?: string;
  /** iPhone: what this server encrypts for the relay with; only while the person has that turned on. */
  sealKey?: string;
  /** Android: a web push address comes with its keys. */
  keys?: { p256dh: string; auth: string };
  /** Android 14 and later: a ring can't fill the lock screen until its switch is on. */
  ringScreenBlocked?: boolean;
}

/** The address last saved, for whom, and what that said about ringing (an iPhone's address for calls, or that an
 *  Android phone can): each can change at any app start. */
const APP_DEVICE_KEY = "bawthub.shell.push";

function savedAppDevice(): { endpoint: string; user: string; rings: string | boolean } | null {
  try {
    const value = JSON.parse(localStorage.getItem(APP_DEVICE_KEY) ?? "null") as { endpoint?: unknown; user?: unknown; rings?: unknown } | null;
    return typeof value?.endpoint === "string" && typeof value.user === "string"
      ? { endpoint: value.endpoint, user: value.user, rings: typeof value.rings === "string" ? value.rings : value.rings === true } : null;
  } catch {
    return null;
  }
}

function rememberAppDevice(endpoint: string | null, rings: string | boolean = false): void {
  try {
    if (endpoint) localStorage.setItem(APP_DEVICE_KEY, JSON.stringify({ endpoint, user: useAppStore.getState().selectedUser, rings }));
    else localStorage.removeItem(APP_DEVICE_KEY);
  } catch {
    // Storage off: a changed address needs turning on again.
  }
}

/** An address on its way to the server, which may have it although the app never heard so. */
const APP_SAVING_KEY = "bawthub.shell.push.saving";

function savingAppDevice(): string | null {
  try {
    return localStorage.getItem(APP_SAVING_KEY);
  } catch {
    return null;
  }
}

function markSaving(endpoint: string | null): void {
  try {
    if (endpoint) localStorage.setItem(APP_SAVING_KEY, endpoint);
    else localStorage.removeItem(APP_SAVING_KEY);
  } catch {
    // Storage off: only an app closed at that very moment is missed.
  }
}

const appDevice = (endpoint: string): DeviceSubscription => ({
  endpoint,
  unsubscribe: async () => {
    rememberAppDevice(null);
    await shellCall("pushDisable");
    return true;
  },
});

const appCanPush = async () => hasCapability(await shellInfo(), "push");
const appRings = async ({ keys, ring }: AppPush) => (keys ? hasCapability(await shellInfo(), "ring") : ring ?? false);
const onIphone = async () => (await shellInfo())?.platform === "ios";

async function appPush(): Promise<DevicePush> {
  if (!(await appCanPush())) return { state: "app-unsupported" };
  let relay: string | undefined;
  let needsKey: { owner: boolean } | undefined;
  if (await onIphone()) {
    const res = await fetch("/api/notifications/apple-push");
    if (!res.ok) throw new RequestError(`Couldn't check notifications (HTTP ${res.status})`, res.status);
    const server = (await res.json()) as { ready: boolean; owner?: boolean; relay?: string };
    if (!server.ready) {
      if (!server.relay || !hasCapability(await shellInfo(), "pushRelay")) needsKey = { owner: server.owner === true };
      else relay = server.relay;
    }
  }
  const { permission, endpoint, ringScreenBlocked, sealKey } = await shellCall<AppPush>("pushState");
  // Offline, the phone may not know its address; the one saved last still says whether it is on.
  const saved = savedAppDevice();
  const at = endpoint ?? (saved?.user === useAppStore.getState().selectedUser ? saved.endpoint : undefined);
  const subscription = at && (await isSaved(at)) ? appDevice(at) : undefined;
  const registered = subscription ? { subscription } : {};
  if (needsKey) return { state: "app-needs-key", ...needsKey, ...registered };
  if (permission === "denied") return { state: "app-blocked", ...registered };
  if (permission === "granted" && subscription && (!relay || sealKey)) {
    return { state: "on", subscription, ...(ringScreenBlocked ? { ringScreenBlocked } : {}), ...(relay ? { relay } : {}) };
  }
  return relay ? { state: "relay-off", relay } : { state: "off" };
}

/** Opens Android's switch for calls on the lock screen; resolves when the user is back. */
export const openRingScreenSettings = (): Promise<void> => shellCall("ringScreenSettings");

/** Whether this device gets the signed-in account's notifications, or why it can't.
 *  Rejects when that couldn't be checked: "off" is only ever a real answer. */
export async function devicePush(): Promise<DevicePush> {
  if (inNativeShell()) return appPush();
  const support = pushSupport(currentPushEnv());
  if (support !== "supported") return { state: support };
  if (Notification.permission === "denied") return { state: "blocked" };
  const subscription = await currentSubscription();
  return subscription ? { state: "on", subscription } : { state: "off" };
}

/** Saving a changed address and turning off wait for each other: neither undoes the other halfway. */
let appTurn: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = appTurn.then(work);
  appTurn = result.catch(() => undefined);
  return result;
}

/** At app start, and when the app says so: an address that changed since this account turned it on is saved again,
 *  and so is a phone whose app has since learned to ring. */
export const refreshAppDevice = (): Promise<void> => inTurn(saveChangedAddress);

async function saveChangedAddress(): Promise<void> {
  const saved = savedAppDevice();
  if (!saved || saved.user !== useAppStore.getState().selectedUser || !(await appCanPush())) return;
  const now = await shellCall<AppPush>("pushState");
  const { endpoint } = now;
  const moved = endpoint !== saved.endpoint;
  if (!endpoint || (!moved && saved.rings === (await appRings(now)))) return;
  // iPhone: turned off meanwhile by the Home Screen web app, so it stays off. On Android only this
  // app turns itself off, which clears `saved`: an old address that is gone was dropped by the
  // server because it had expired, and the new one takes its place.
  if (!now.keys && !(await isSaved(saved.endpoint))) return rememberAppDevice(null);
  await saveApp(endpoint, now);
  if (moved) await forget(saved.endpoint);
}

/** VAPID public key (base64url) → the bytes PushManager.subscribe wants. */
export function keyBytes(base64url: string): Uint8Array {
  const padded = base64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** This server's key: a device takes pushes signed with it and no other. */
async function publicKey(): Promise<string> {
  const res = await fetch(`${BASE}/public-key`);
  if (!res.ok) throw new RequestError(`Push isn't available right now (HTTP ${res.status})`, res.status);
  return ((await res.json()) as { publicKey: string }).publicKey;
}

async function registration():Promise<ServiceWorkerRegistration> {
  // main.tsx registers the worker at boot; register again is a no-op if so.
  await navigator.serviceWorker.register("/share-target-sw.js").catch(() => undefined);
  return navigator.serviceWorker.ready;
}

/** On an iPhone with the app's address for this server, so a tapped notification opens here and
 *  not on another one. The Android app has an address per server and knows it by that. */
async function saveApp(endpoint: string, app: AppPush): Promise<void> {
  const { topic, keys, ring, sealKey } = app;
  const rings = await appRings(app);
  markSaving(endpoint);
  await save(keys ? { endpoint, keys, rings: rings === true } : { endpoint, topic, ring, sealKey, server: window.location.origin });
  rememberAppDevice(endpoint, rings);
  markSaving(null);
}

async function save(device: PushSubscriptionJSON | { endpoint: string; keys: object; rings: boolean } | { endpoint: string; topic?: string; ring?: string; sealKey?: string; server: string }): Promise<void> {
  const res = await fetch(`${BASE}/subscriptions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(device),
  });
  if (!res.ok) throw new RequestError(`Couldn't save this device (HTTP ${res.status})`, res.status);
}

async function isSaved(endpoint: string): Promise<boolean> {
  const res = await fetch(`${BASE}/subscriptions/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint }),
  });
  if (!res.ok) throw new RequestError(`Couldn't check notifications (HTTP ${res.status})`, res.status);
  return ((await res.json()) as { enabled?: boolean }).enabled === true;
}

async function forget(endpoint: string): Promise<void> {
  const res = await fetch(`${BASE}/subscriptions`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint }),
  });
  if (!res.ok) throw new RequestError(`Couldn't turn off notifications (HTTP ${res.status})`, res.status);
}

async function browserSubscription(): Promise<PushSubscription | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** This device's subscription when it is enabled for the signed-in account; null when off.
 *  Read-only: a browser left subscribed by another account shows as off here. */
async function currentSubscription(): Promise<PushSubscription | null> {
  const subscription = await browserSubscription();
  if (!subscription || Notification.permission !== "granted") return null;
  return (await isSaved(subscription.endpoint)) ? subscription : null;
}

/** The phone's side always goes, also without a saved address: its key for the relay must not stay behind. */
async function letGoOfApp(endpoint?: string): Promise<void> {
  for (const at of new Set([endpoint, savedAppDevice()?.endpoint, savingAppDevice()])) if (at) await forget(at).catch(() => undefined);
  rememberAppDevice(null);
  markSaving(null);
  if (await appCanPush()) await shellCall("pushDisable").catch(() => undefined);
}

/** Called before sign-out: this device stops receiving the account's pushes.
 *  There is no retry after it, so the device lets go even if the server didn't hear. */
export const dropDeviceSubscription = (): Promise<void> => inTurn(async () => {
  if (inNativeShell()) return letGoOfApp();
  const subscription = await browserSubscription().catch(() => null);
  if (!subscription) return;
  await forget(subscription.endpoint).catch(() => undefined);
  await subscription.unsubscribe().catch(() => undefined);
});

async function enableApp(relay: boolean): Promise<"enabled" | "denied"> {
  const iphone = await onIphone();
  const now = await shellCall<AppPush>("pushEnable", iphone ? { relay } : { vapid: await publicKey() });
  const { permission, endpoint } = now;
  if (permission !== "granted") return "denied";
  try {
    if (!endpoint) {
      throw new Error(iphone
        ? "Apple didn't register this iPhone. Check its connection and try again."
        : "Google didn't register this phone. Check its connection and that Google Play services is on, then try again.");
    }
    if (relay && !now.sealKey) throw new Error("This iPhone couldn't make a key for your server. Try again.");
    await saveApp(endpoint, now);
  } catch (err) {
    // Not on, so nothing stays behind. The server may have saved it even when its answer was lost.
    await letGoOfApp(endpoint);
    throw err;
  }
  return "enabled";
}

/** Ask permission (call straight from a tap: iOS requires it), subscribe, save.
 *  relay: the person agreed to BawtHub's push service, on the screen that says what it sees. */
export async function enablePush({ relay = false } = {}): Promise<"enabled" | "denied"> {
  if (inNativeShell()) return inTurn(() => enableApp(relay));
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "denied";
  const vapid = await publicKey();
  const reg = await registration();
  let subscription = await reg.pushManager.getSubscription();
  // A subscription made with another key can't receive our pushes.
  if (subscription) {
    const existing = subscription.options.applicationServerKey;
    const wanted = keyBytes(vapid);
    const same = existing && new Uint8Array(existing).length === wanted.length
      && new Uint8Array(existing).every((b, i) => b === wanted[i]);
    if (!same) {
      await subscription.unsubscribe();
      subscription = null;
    }
  }
  subscription ??= await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(vapid) as BufferSource,
  });
  await save(subscription.toJSON());
  return "enabled";
}

/** Rejects when the server didn't confirm; the device is kept, so it can be tried again. */
export const disablePush = (subscription: DeviceSubscription): Promise<void> => inTurn(async () => {
  // The app's address may have changed since the page read it.
  const now = inNativeShell() ? savedAppDevice()?.endpoint : undefined;
  if (now && now !== subscription.endpoint) await forget(now);
  await forget(subscription.endpoint);
  // The server no longer sends to it, whatever the device answers.
  await subscription.unsubscribe().catch(() => undefined);
});

export async function sendTestPush(): Promise<{ devices: number; sent: number }> {
  const res = await fetch(`${BASE}/test`, { method: "POST" });
  if (!res.ok) throw new RequestError(`Test push failed (HTTP ${res.status})`, res.status);
  return (await res.json()) as { devices: number; sent: number };
}
