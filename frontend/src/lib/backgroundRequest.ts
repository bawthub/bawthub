/**
 * Background requests: polls the user didn't ask for (TASK-1233).
 *
 * The global fetch notifier toasts every 5xx and network failure on our API.
 * A status poll that fails every 30 seconds would put a toast on every page,
 * so a poll marks itself with this header and shows its own failure where it
 * matters (an inline "unavailable" in the panel that uses it). Sign-in
 * recovery and the user check still apply to it.
 *
 * A request the user did ask for, on a page that shows its failure itself, uses
 * the same header with another value (TASK-4322): only the "Server error" toast
 * is skipped, and a server that is down still raises "Reconnecting".
 */

export const BACKGROUND_REQUEST_HEADER = "X-BawtHub-Background";
const BACKGROUND = "1";
const SHOWN_BY_CALLER = "shown";

function marked(init: RequestInit, value: string): RequestInit {
  const headers = new Headers(init.headers);
  headers.set(BACKGROUND_REQUEST_HEADER, value);
  return { ...init, headers };
}

function markOf(input: Parameters<typeof fetch>[0], init?: RequestInit): string | null {
  const headers = init?.headers ?? (typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined);
  return headers ? new Headers(headers).get(BACKGROUND_REQUEST_HEADER) : null;
}

/** `init` with the background header added. */
export function backgroundRequest(init: RequestInit = {}): RequestInit {
  return marked(init, BACKGROUND);
}

/** Whether a fetch call was marked as a background request. */
export function isBackgroundRequest(input: Parameters<typeof fetch>[0], init?: RequestInit): boolean {
  return markOf(input, init) === BACKGROUND;
}

/**
 * `init` for a request whose failure is always visible where it was made. Don't
 * use it for a request shared with a place that shows nothing, or whose error
 * goes to `notifyRequestFailure`, which leaves a 5xx to the toast this skips.
 */
export function failureShownByCaller(init: RequestInit = {}): RequestInit {
  return marked(init, SHOWN_BY_CALLER);
}

/** Whether the caller of a fetch shows its failure itself. */
export function isFailureShownByCaller(input: Parameters<typeof fetch>[0], init?: RequestInit): boolean {
  return markOf(input, init) === SHOWN_BY_CALLER;
}
