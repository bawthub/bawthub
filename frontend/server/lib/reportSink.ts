/** Limits for the write-only routes browsers report to, which take requests from anyone. */
import type { Context, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";

export interface ReportLimit {
  maxBytes: number;
  perMinute: number;
}

/** What a caller nobody vouches for may send. */
export const ANONYMOUS_REPORTS: ReportLimit = { maxBytes: 16_384, perMinute: 60 };

/** One process-wide minute window; `onLimited` hears about each window's first refusal. */
export function limitReports(
  { maxBytes, perMinute }: ReportLimit, onLimited: () => void, now: () => number = Date.now,
): MiddlewareHandler {
  const limitBody = bodyLimit({ maxSize: maxBytes });
  let windowStart = now();
  let requests = 0;
  return async (c: Context, next) => {
    const time = now();
    if (time - windowStart >= 60_000) {
      windowStart = time;
      requests = 0;
    }
    if (++requests > perMinute) {
      if (requests === perMinute + 1) onLimited();
      c.header("Retry-After", "60");
      return c.body(null, 429);
    }
    return limitBody(c, next);
  };
}

/** One log line whatever the caller sent: control characters and line breaks are written as escapes. */
export function logLine(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (char) =>
    char === "\n" ? "\\n" : `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
