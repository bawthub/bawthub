/**
 * TASK-2951: one spoken reply at a time in the phone app. The main app and the
 * assistant sheet run separate pages that both hear the bot's voice stream;
 * the app shell's lock decides which one plays (see PlaybackLock.kt). A page
 * asks before playing a reply, releases it when done, and stops when told the
 * lock moved elsewhere. In a browser, or an older app without the lock,
 * every request is granted and nothing else changes.
 */
import { hasCapability, inNativeShell, onShellEvent, shellCall, shellInfo } from "./nativeShell";

let supported: Promise<boolean> | null = null;

function lockAvailable(): Promise<boolean> {
  if (!inNativeShell()) return Promise.resolve(false);
  supported ??= shellInfo().then((info) => hasCapability(info, "playbackLock"));
  return supported;
}

/**
 * May this page play reply [turnId]? `inCall`: this page's bot is in a call.
 * The call holds the lock for its whole length and refuses everything else,
 * but the page only gets turns the call didn't start (another bot's delivery;
 * the server skips the call's own), so it plays them without asking
 * (TASK-3101: a reply to Al's message was silently refused mid-call).
 */
export async function acquirePlayback(turnId: string | null, { inCall = false }: { inCall?: boolean } = {}): Promise<boolean> {
  if (inCall) return true;
  if (!(await lockAvailable())) return true;
  try {
    const r = await shellCall<{ granted?: boolean }>("playbackAcquire", turnId ? { turnId } : {});
    return r?.granted !== false;
  } catch {
    return true;
  }
}

export function releasePlayback(): void {
  void lockAvailable().then((ok) => ok && shellCall("playbackRelease").catch(() => {}));
}

/** Silences every spoken reply in the app, on every page. */
export function stopAllPlayback(): void {
  void lockAvailable().then((ok) => ok && shellCall("playbackStopAll").catch(() => {}));
}

/** Called when another page took the lock, or Stop was pressed anywhere. */
export function onPlaybackRevoked(callback: () => void): () => void {
  return onShellEvent("playbackRevoked", () => callback());
}

/** Test hook. */
export function resetPlaybackLockForTests(): void {
  supported = null;
}
