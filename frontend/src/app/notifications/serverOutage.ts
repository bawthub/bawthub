import { notify } from "@/lib/notifications/notify";
import { emitAppResync, onAppResync } from "@/lib/appResync";
import { announcedRestart, onAnnouncedRestartChange } from "@/app/system/announcedRestart";
import { BACKEND_UNAVAILABLE } from "@/lib/backendUnavailable";

/**
 * TASK-2772: one calm "Reconnecting…" state while the server is unavailable.
 *
 * During a restart every in-flight request fails at once (network errors,
 * 502/503/504, the user guard's 503 user_directory_unavailable). Toasting each
 * one buried the screen. Instead the first such failure raises a single sticky
 * notice; further outage failures stay silent. The notice clears itself when a
 * path that failed answers again, or on the stream controller's app:resync
 * (which also makes features refetch; the stream itself runs through llm-bawt).
 *
 * A path that failed may never be asked again, so another path can clear it too,
 * if it proves the part that was down is back. Nothing answering at all is over
 * once the web server answers. The web server answering that llm-bawt is down is
 * over only once llm-bawt answers. No timers or probes: recovery is detected
 * from traffic the app already makes, including frames on the live stream.
 *
 * A failure is reported here only after the sign-in check, so the answer that
 * proves recovery can come first, with nothing after it to clear the notice
 * (TASK-4264). Such a failure is an ordinary one, not an outage.
 */

let noticeId: string | null = null;
/** Counts good answers, so a failure can tell whether one came after it. */
let answers = 0;
let lastLlmBawtAnswer = 0;
/** API paths that failed in this outage. */
const failedPaths = new Set<string>();
/** The web server itself reported a failure behind it, so it was up all along. */
let backendDown = false;
/** Paths the web server only passes on to llm-bawt. */
const LLM_BAWT_PATH = /^\/api\/(chat$|(llm|media|chat\/(proxy|history|turn-logs))(\/|$))/;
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
  if (!body || body.includes("user_directory_unavailable") || body.includes(BACKEND_UNAVAILABLE)) return true;
  return !isAppReply(body); // proxy/HTML page, not an app error
}

/** A failure our own web server wrote, as opposed to a proxy's page or nothing. */
export function isAppReply(body: string): boolean {
  return /"(error|detail|message)"/.test(body);
}

/** Taken as a request fails, for {@link enterServerOutage}'s `failedAt`. */
export function answersSoFar(): number {
  return answers;
}

/**
 * `fromApp`: our web server answered, reporting that something behind it is down.
 * False when the server has answered since the failure and no outage is showing:
 * nothing is said here, so the failure is the caller's to report.
 */
export function enterServerOutage(path: string, fromApp = false, failedAt = answers): boolean {
  if (announcedRestart()) return true;
  if ((fromApp || backendDown ? lastLlmBawtAnswer : answers) > failedAt) return noticeId !== null;
  failedPaths.add(path);
  if (fromApp) backendDown = true;
  if (noticeId) return true;
  noticeId = notify.warning("The server is restarting or unreachable. This clears by itself when it's back.", {
    title: "Reconnecting…",
    dedupeKey: "server-outage",
    durationMs: null,
    source: "fetch",
  });
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    unsubscribe ??= onAppResync(() => clearServerOutage(true));
  }
  return true;
}

/** [path] answered; `ok` is false for a refusal, which the web server can give alone. */
export function notePathHealthy(path: string, ok = true): void {
  if (ok) {
    answers++;
    if (LLM_BAWT_PATH.test(path)) lastLlmBawtAnswer = answers;
  }
  if (failedPaths.has(path)) clearServerOutage();
  // Quietly: refetching everything while some path still fails would raise the
  // notice again and go round in circles.
  else if (ok && noticeId && (!backendDown || LLM_BAWT_PATH.test(path))) clearServerOutage(true);
}

function clearServerOutage(quiet = false): void {
  failedPaths.clear();
  backendDown = false;
  if (!noticeId) return;
  notify.dismiss(noticeId);
  noticeId = null;
  // The app stream may have stayed up (only the backend restarted), so no
  // resync would follow; announce one so features refetch what failed.
  if (!quiet && typeof window !== "undefined" && typeof window.dispatchEvent === "function") emitAppResync({ reason: "reconnect", gapMs: 0 });
}

/** Tests only. */
export function resetServerOutage(): void {
  clearServerOutage(true);
  unsubscribe?.();
  unsubscribe = null;
}
