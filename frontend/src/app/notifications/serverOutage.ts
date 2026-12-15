import { notify } from "./notify";
import { emitAppResync, onAppResync } from "@/app/chat/stream/appResync";
import { announcedRestart, onAnnouncedRestartChange } from "@/app/system/announcedRestart";

/**
 * TASK-2772: one calm "Reconnecting…" state while the server is unavailable.
 *
 * During a restart every in-flight request fails at once (network errors,
 * 502/503/504, the user guard's 503 user_directory_unavailable). Toasting each
 * one buried the screen. Instead the first such failure raises a single sticky
 * notice; further outage failures stay silent. The notice clears itself on the
 * next healthy API response or the stream controller's app:resync (which also
 * makes features refetch). No timers or probes: recovery is detected from
 * traffic the app already makes.
 */

let noticeId: string | null = null;
let unsubscribe: (() => void) | null = null;

/** True while the server is down or announced its own restart (TASK-3250):
 * callers keep their per-request error toasts quiet either way. */
export function isServerOutage(): boolean {
  return noticeId !== null || announcedRestart() !== null;
}

// An announced restart is shown by the ops strip; drop the guessed notice.
onAnnouncedRestartChange((restart) => { if (restart) clearServerOutage(true); });

/** Statuses that mean "server unavailable" rather than "this request broke". */
export function isOutageStatus(status: number, body?: string): boolean {
  if (status === 502 || status === 504) return true;
  if (status !== 503) return false;
  // A plain 503 from a healthy server (e.g. a feature's own dependency) is a
  // real error; only gateway/startup unavailability counts as an outage.
  if (!body || body.includes("user_directory_unavailable")) return true;
  return !/"(error|detail|message)"/.test(body); // proxy/HTML page, not an app error
}

export function enterServerOutage(): void {
  if (noticeId || announcedRestart()) return;
  noticeId = notify.warning("The server is restarting or unreachable. This clears by itself when it's back.", {
    title: "Reconnecting…",
    dedupeKey: "server-outage",
    durationMs: null,
    source: "fetch",
  });
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    unsubscribe ??= onAppResync(() => clearServerOutage(true));
  }
}

export function clearServerOutage(fromResync = false): void {
  if (!noticeId) return;
  notify.dismiss(noticeId);
  noticeId = null;
  // The app stream may have stayed up (only the backend restarted), so no
  // resync would follow; announce one so features refetch what failed.
  if (!fromResync && typeof window !== "undefined" && typeof window.dispatchEvent === "function") emitAppResync({ reason: "reconnect", gapMs: 0 });
}

/** Tests only. */
export function resetServerOutage(): void {
  clearServerOutage(true);
  unsubscribe?.();
  unsubscribe = null;
}
