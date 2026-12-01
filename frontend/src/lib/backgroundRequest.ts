/**
 * Background requests: polls the user didn't ask for (TASK-1233).
 *
 * The global fetch notifier toasts every 5xx and network failure on our API.
 * A status poll that fails every 30 seconds would put a toast on every page,
 * so a poll marks itself with this header and shows its own failure where it
 * matters (an inline "unavailable" in the panel that uses it). Sign-in
 * recovery and the user check still apply to it.
 */

export const BACKGROUND_REQUEST_HEADER = "X-BawtHub-Background";

/** `init` with the background header added. */
export function backgroundRequest(init: RequestInit = {}): RequestInit {
  const headers = new Headers(init.headers);
  headers.set(BACKGROUND_REQUEST_HEADER, "1");
  return { ...init, headers };
}

/** Whether a fetch call was marked as a background request. */
export function isBackgroundRequest(input: RequestInfo | URL, init?: RequestInit): boolean {
  const headers = init?.headers ?? (typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined);
  if (!headers) return false;
  return new Headers(headers).get(BACKGROUND_REQUEST_HEADER) === "1";
}
