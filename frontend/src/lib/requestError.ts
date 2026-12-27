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
 * reported with its coalesced banner or an SSO notice (TASK-2329). The error
 * the caller gets is tagged here, so its type and message stay its own.
 */
const reportedFailures = new WeakSet<object>();

/** Record that this thrown error is already in front of the user: a global notice, or the page itself. */
export function markFailureReported(err: unknown): void {
  if (typeof err === "object" && err !== null) reportedFailures.add(err);
}

/** Whether this exact error was marked with `markFailureReported`. */
export function isFailureReported(err: unknown): boolean {
  return typeof err === "object" && err !== null && reportedFailures.has(err);
}

const ownWords = new WeakMap<Response, string>();

/**
 * The error for a failed response a page words itself instead of giving the
 * server's reason. The "Server error" toast looks for these words on a Settings
 * page as well (failureOnPage.ts), so the page can't be said to show nothing.
 */
export function failureInWords<E extends Error>(response: Response, error: E): E {
  ownWords.set(response, error.message);
  return error;
}

/** The page's own words for this failed response, once it has any. */
export function wordsForFailure(response: Response): string | undefined {
  return ownWords.get(response);
}

/** True when the global fetch notifier has already reported this failure. */
export function serverErrorAlreadyShown(err: unknown): boolean {
  if (isFailureReported(err)) return true;
  // Gate refusals are intentionally not toasted by the global fetch notifier.
  // Keep caller feedback for a refused profile save or bot-model move.
  return err instanceof RequestError && err.status >= 500 && !refusalFromDetail(err.status, err.message);
}
