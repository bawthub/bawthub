/**
 * TASK-3316: a fetch to llm-bawt that failed while connecting never delivered
 * its request, so the browser may safely hold and re-send it. Any later
 * failure (reset mid-request, timeout after connect) is uncertain and is not
 * reported this way.
 */
const CONNECT_FAILURES = new Set([
  "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT",
]);

/** The body a proxy route returns (status 503) when llm-bawt could not be reached at all. */
export const APP_UNREACHABLE = "app_unreachable";

export function failedToConnect(err: unknown): boolean {
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause;
  return typeof cause?.code === "string" && CONNECT_FAILURES.has(cause.code);
}
