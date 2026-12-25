import { refusalFromDetail } from "./systemGate";

/**
 * An HTTP failure from one of our own API clients, carrying its status.
 *
 * The global fetch notifier already toasts same-origin 5xx server errors
 * ("Server error (500)"), so a call site that also toasts the thrown message
 * shows the same failure twice (TASK-2317). Clients throw this so callers can
 * tell that case apart; see `notifyRequestFailure`.
 */
export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** The server's name for the failure, to branch on; `message` is for people. */
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "RequestError";
  }
}

/**
 * Network failures (backend unreachable) the global fetch notifier has already
 * reported with its coalesced banner or an SSO notice (TASK-2329). The original
 * error is rethrown unchanged, so it is tagged here rather than wrapped.
 */
const reportedFailures = new WeakSet<object>();

/** Record that the global fetch notifier has already reported this thrown error. */
export function markFailureReported(err: unknown): void {
  if (typeof err === "object" && err !== null) reportedFailures.add(err);
}

/** True when the global fetch notifier has already reported this failure. */
export function serverErrorAlreadyShown(err: unknown): boolean {
  if (typeof err === "object" && err !== null && reportedFailures.has(err)) return true;
  // Gate refusals are intentionally not toasted by the global fetch notifier.
  // Keep caller feedback for a refused profile save or bot-model move.
  return err instanceof RequestError && err.status >= 500 && !refusalFromDetail(err.status, err.message);
}
