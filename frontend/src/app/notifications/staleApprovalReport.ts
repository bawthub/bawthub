import type { StaleApprovalCleared } from "./crossBotApprovalsSync";

/** At most this many reports per window, per tab (TASK-1672). Extra clears are counted, not sent. */
export const STALE_REPORT_LIMIT = 5;
export const STALE_REPORT_WINDOW_MS = 10 * 60_000;

export interface StaleApprovalReporterDeps {
  send?: (body: string) => void;
  now?: () => number;
}

const postClog = (body: string) => {
  void fetch("/api/clog", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    keepalive: true,
  }).catch(() => {});
};

/**
 * Evidence for a missed live `approval_resolved` (TASK-1672): a hydration
 * removed an ID the client still held as pending. Sends the request id, how
 * long it was held and which signal caught it to the bounded /api/clog ring.
 * No tool arguments, prompts or user data.
 */
export function createStaleApprovalReporter(deps: StaleApprovalReporterDeps = {}) {
  const send = deps.send ?? postClog;
  const now = deps.now ?? Date.now;
  let windowStart = -Infinity;
  let sent = 0;
  let suppressed = 0;

  return (cleared: readonly StaleApprovalCleared[]): void => {
    if (!cleared.length) return;
    const at = now();
    if (at - windowStart >= STALE_REPORT_WINDOW_MS) {
      windowStart = at;
      sent = 0;
    }
    if (sent >= STALE_REPORT_LIMIT) {
      suppressed += cleared.length;
      return;
    }
    sent += 1;
    const items = cleared.slice(0, 20).map((c) => `${c.botId}/${c.requestId} held=${Math.round(c.heldMs / 1000)}s`);
    const text = `[approvals] hydration cleared ${cleared.length} stale pending approval(s) via ${cleared[0].trigger}` +
      `${suppressed ? ` (+${suppressed} suppressed earlier)` : ""}: ${items.join(", ")}`;
    suppressed = 0;
    send(JSON.stringify({
      ua: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
      entries: [{ ts: at, level: "warn", url: typeof location !== "undefined" ? location.pathname : undefined, text }],
    }));
  };
}

export const reportStaleApprovalsCleared = createStaleApprovalReporter();
