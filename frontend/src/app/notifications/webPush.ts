/**
 * This device's web push subscription (TASK-2812).
 *
 * The app's one service worker (public/share-target-sw.js) shows pushes and
 * opens their link on tap. Here: whether this browser can take pushes, and
 * enabling/disabling them for this device against
 * /api/notifications/web-push/*.
 */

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

/** VAPID public key (base64url) → the bytes PushManager.subscribe wants. */
export function keyBytes(base64url: string): Uint8Array {
  const padded = base64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function registration(): Promise<ServiceWorkerRegistration> {
  // main.tsx registers the worker at boot; register again is a no-op if so.
  await navigator.serviceWorker.register("/share-target-sw.js").catch(() => undefined);
  return navigator.serviceWorker.ready;
}

async function save(subscription: PushSubscription): Promise<void> {
  const res = await fetch(`${BASE}/subscriptions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(subscription.toJSON()),
  });
  if (!res.ok) throw new Error(`Couldn't save this device (HTTP ${res.status})`);
}

async function browserSubscription(): Promise<PushSubscription | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** This device's subscription when it is enabled for the signed-in account; null when off.
 *  Read-only: a browser left subscribed by another account shows as off here. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  const subscription = await browserSubscription();
  if (!subscription || Notification.permission !== "granted") return null;
  const res = await fetch(`${BASE}/subscriptions/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  });
  if (!res.ok) return null;
  return ((await res.json()) as { enabled?: boolean }).enabled ? subscription : null;
}

/** Called before sign-out: this browser stops receiving the account's pushes. */
export async function dropDeviceSubscription(): Promise<void> {
  const subscription = await browserSubscription().catch(() => null);
  if (subscription) await disablePush(subscription).catch(() => undefined);
}

/** Ask permission (call straight from a tap: iOS requires it), subscribe, save. */
export async function enablePush(): Promise<"enabled" | "denied"> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "denied";
  const res = await fetch(`${BASE}/public-key`);
  if (!res.ok) throw new Error(`Push isn't available right now (HTTP ${res.status})`);
  const { publicKey } = (await res.json()) as { publicKey: string };
  const reg = await registration();
  let subscription = await reg.pushManager.getSubscription();
  // A subscription made with another key can't receive our pushes.
  if (subscription) {
    const existing = subscription.options.applicationServerKey;
    const wanted = keyBytes(publicKey);
    const same = existing && new Uint8Array(existing).length === wanted.length
      && new Uint8Array(existing).every((b, i) => b === wanted[i]);
    if (!same) {
      await subscription.unsubscribe();
      subscription = null;
    }
  }
  subscription ??= await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: keyBytes(publicKey) as BufferSource,
  });
  await save(subscription);
  return "enabled";
}

export async function disablePush(subscription: PushSubscription): Promise<void> {
  await fetch(`${BASE}/subscriptions`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  }).catch(() => undefined);
  await subscription.unsubscribe();
}

export async function sendTestPush(): Promise<{ devices: number; sent: number }> {
  const res = await fetch(`${BASE}/test`, { method: "POST" });
  if (!res.ok) throw new Error(`Test push failed (HTTP ${res.status})`);
  return (await res.json()) as { devices: number; sent: number };
}
