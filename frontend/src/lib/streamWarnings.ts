/**
 * The failure categories llm-bawt puts on a chat stream warning (TASK-1233):
 * "request_failed: …" when the request failed, "stream_interrupted: …" when the
 * stream broke. A warning without one is advisory (e.g. a model fallback).
 * Shared by the Hono chat proxy and the client so both read a warning the same way.
 */
export const STREAM_FAILURE_CATEGORY = /^(?:request_failed|stream_interrupted):/;

/** Whether a chat stream warning reports a failed or broken request. */
export function isStreamFailureWarning(warning: unknown): boolean {
  return STREAM_FAILURE_CATEGORY.test(String(warning));
}
