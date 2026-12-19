/**
 * TASK-2951: one spoken reply at a time in the phone app. The main app and the
 * assistant sheet run separate pages that both hear the bot's voice stream;
 * the app shell's lock decides which one plays (see PlaybackLock.kt). A page
 * asks before playing a reply, releases it when done, and stops when told the
 * lock moved elsewhere. In a browser, or an older app without the lock,
 * every request is granted and nothing else changes.
 *
 * TASK-3492: grants are token-scoped inside the page. The native lock is held
 * per page, so a release only reaches it when the releasing token is the
 * page's current owner. A late grant for a turn that was already dropped, or a
 * cleanup from an older surface, can then never release a newer grant.
 */
import { hasCapability, inNativeShell, onShellEvent, shellCall, shellInfo } from "./nativeShell";

export type PlaybackToken = number;

let supported: Promise<boolean> | null = null;
let nextToken = 1;
/** The token that currently owns this page's grant, or null. */
let owner: PlaybackToken | null = null;
/** True when the current owner holds the native lock (not a call or browser grant). */
let ownerNative = false;

function lockAvailable(): Promise<boolean> {
  if (!inNativeShell()) return Promise.resolve(false);
  supported ??= shellInfo().then((info) => hasCapability(info, "playbackLock"));
  return supported;
}

/**
 * May this page play reply [turnId]? Resolves to a token on a grant, null on
 * a refusal. `inCall`: this page's bot is in a call. The call holds the lock
 * for its whole length and refuses everything else, but the page only gets
 * turns the call didn't start (another bot's delivery; the server skips the
 * call's own), so it plays them without asking (TASK-3101).
 */
export async function acquirePlayback(
  turnId: string | null,
  { inCall = false }: { inCall?: boolean } = {},
): Promise<PlaybackToken | null> {
  const token = nextToken++;
  let native = false;
  if (!inCall && (await lockAvailable())) {
    try {
      const r = await shellCall<{ granted?: boolean }>("playbackAcquire", turnId ? { turnId } : {});
      if (r?.granted === false) return null;
      native = true;
    } catch {
      native = false;
    }
  }
  // A newer grant supersedes an older one: the page holds one native lock,
  // and an older request that lands after it is already stale.
  if (owner !== null && owner > token) return null;
  owner = token;
  ownerNative = native;
  return token;
}

/** Releases [token]'s grant. Does nothing unless it is the current owner. */
export function releasePlayback(token: PlaybackToken | null): void {
  if (token === null || owner !== token) return;
  const native = ownerNative;
  owner = null;
  ownerNative = false;
  if (native) void shellCall("playbackRelease").catch(() => {});
}

/** The token that owns this page's grant right now. */
export function currentPlaybackOwner(): PlaybackToken | null {
  return owner;
}

/** Silences every spoken reply in the app, on every page. */
export function stopAllPlayback(): void {
  void lockAvailable().then((ok) => ok && shellCall("playbackStopAll").catch(() => {}));
}

/**
 * Called when another page took the lock, or Stop was pressed anywhere, with
 * the token that lost its grant (null when this page held none).
 */
const revokeListeners = new Set<(revoked: PlaybackToken | null) => void>();
let unsubscribeShell: (() => void) | null = null;

export function onPlaybackRevoked(callback: (revoked: PlaybackToken | null) => void): () => void {
  revokeListeners.add(callback);
  unsubscribeShell ??= onShellEvent("playbackRevoked", () => {
    const revoked = owner;
    owner = null;
    ownerNative = false;
    for (const listener of [...revokeListeners]) listener(revoked);
  });
  return () => {
    revokeListeners.delete(callback);
    if (revokeListeners.size === 0) {
      unsubscribeShell?.();
      unsubscribeShell = null;
    }
  };
}

/** Test hook. */
export function resetPlaybackLockForTests(): void {
  supported = null;
  owner = null;
  ownerNative = false;
  revokeListeners.clear();
  unsubscribeShell?.();
  unsubscribeShell = null;
}
