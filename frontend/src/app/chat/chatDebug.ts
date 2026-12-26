/**
 * Chat streaming debug logger for Chrome DevTools.
 *
 * Toggle on:   localStorage.setItem('debug:chat', '1')
 * Toggle off:  localStorage.removeItem('debug:chat')
 *
 * Per-chunk progress (CHUNK) is verbose-only — DONE already prints final
 * { chunks, bytes, contentLen }, so chunks just spam unless you're actively
 * debugging a stalled stream. Per-token SSE text_delta/reasoning_delta events
 * log under the same CHUNK tag for the same reason. Opt in with either:
 *   localStorage.setItem('debug:chat', 'verbose')
 *   localStorage.setItem('debug:chat', '1') plus
 *   localStorage.setItem('debug:chat:chunks', '1')
 * debug:chat:chunks alone prints nothing; debug:chat must also be on.
 *
 * Near-zero cost when disabled: each call does one localStorage read, so a
 * flag set in this tab's console takes effect immediately.
 */
import { readDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

type Tag = "req" | "res" | "chunk" | "tool" | "warn" | "done" | "err" | "sse" | "abort" | "toolmap";

const STYLES: Record<Tag, { label: string; bg: string }> = {
  req:   { label: "\u2B06 REQ",   bg: "#4CAF50" },
  res:   { label: "\u2B07 RES",   bg: "#2196F3" },
  chunk: { label: "\u25FC CHUNK", bg: "#757575" },
  tool:  { label: "\uD83D\uDD27 TOOL",  bg: "#FF9800" },
  warn:  { label: "\u26A0 WARN",  bg: "#FFC107" },
  done:  { label: "\u2713 DONE",  bg: "#4CAF50" },
  err:   { label: "\u2717 ERR",   bg: "#F44336" },
  sse:   { label: "\uD83D\uDCE1 SSE",   bg: "#9C27B0" },
  abort: { label: "\u26D4 ABORT", bg: "#F44336" },
  toolmap: { label: "\uD83E\uDDE9 TOOLMAP", bg: "#E91E63" },
};

/** The "Debug logging" switch: off forgets the setting. */
export const CHAT_DEBUG_FORMAT = {
  read: (raw: string | null) => raw === "1",
  write: (on: boolean) => (on ? "1" : null),
};

function isEnabled(): boolean {
  const v = readDevicePreference(DEVICE_PREF_KEYS.chatDebug);
  return v === "1" || v === "verbose";
}

/**
 * Per-chunk progress is opt-in: either `debug:chat=verbose` or the dedicated
 * `debug:chat:chunks=1` flag. Keeps the default debug stream readable.
 */
function isChunkLoggingEnabled(): boolean {
  return readDevicePreference(DEVICE_PREF_KEYS.chatDebugChunks) === "1"
    || readDevicePreference(DEVICE_PREF_KEYS.chatDebug) === "verbose";
}

/** Per-stream start timestamps for elapsed-time calculation */
const streamTimers = new Map<string, number>();

/** Stream key → bot id, captured from the initial request log. */
const streamBots = new Map<string, string>();

/** Bot id → real configured swatch hex, registered from the cached bot config. */
const botColors = new Map<string, string>();

export function registerChatDebugBotColors(colors: Record<string, string>): void {
  botColors.clear();
  for (const [botId, color] of Object.entries(colors)) {
    if (botId && color) botColors.set(botId, color);
  }
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function botBadgeColor(botId: string): string {
  if (botId === "global") return "#475569";
  const configured = botColors.get(botId);
  if (configured) return configured;
  const hue = hashString(botId) % 360;
  return `hsl(${hue} 72% 42%)`;
}

function readBotId(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const maybeBotId = (data as Record<string, unknown>).botId ?? (data as Record<string, unknown>).bot_id;
  return typeof maybeBotId === "string" && maybeBotId ? maybeBotId : null;
}

/**
 * TASK-1095: hard console budget. DevTools rendering styled object logs is far
 * more expensive than the events themselves; a burst must never lock the tab.
 */
const LOG_BUDGET_PER_SECOND = 60;
let logWindowStart = 0;
let logWindowCount = 0;
let logSuppressed = 0;

function withinLogBudget(now: number): boolean {
  if (now - logWindowStart >= 1000) {
    if (logSuppressed > 0) console.warn(`[chatDebug] suppressed ${logSuppressed} log lines over budget (${LOG_BUDGET_PER_SECOND}/s)`);
    logWindowStart = now;
    logWindowCount = 0;
    logSuppressed = 0;
  }
  if (++logWindowCount <= LOG_BUDGET_PER_SECOND) return true;
  logSuppressed += 1;
  return false;
}

export function chatDebug(tag: Tag, streamKey: string, data?: unknown): void {
  if (!isEnabled()) return;
  // CHUNK is the only tag that fires repeatedly during a single stream.
  // Suppress it by default — the DONE log already carries the final totals.
  if (tag === "chunk" && !isChunkLoggingEnabled()) return;

  const style = STYLES[tag];
  const now = Date.now();
  const botId = readBotId(data) ?? streamBots.get(streamKey) ?? (streamKey === "global" ? "global" : streamKey);

  // Manage per-stream timer
  if (tag === "req") {
    streamTimers.set(streamKey, now);
  }
  if (botId && botId !== "global") {
    streamBots.set(streamKey, botId);
  }
  const t0 = streamTimers.get(streamKey) ?? now;
  const elapsed = now - t0;
  if (tag === "done" || tag === "err" || tag === "abort") {
    streamTimers.delete(streamKey);
    streamBots.delete(streamKey);
  }

  if (!withinLogBudget(now)) return;
  const badge = `%c ${style.label} %c +${elapsed}ms %c ${botId} %c ${streamKey}`;
  const badgeStyles = [
    `background:${style.bg};color:#fff;padding:1px 5px;border-radius:3px;font-weight:bold`,
    "color:#888;font-style:italic",
    `background:${botBadgeColor(botId)};color:#fff;padding:1px 5px;border-radius:3px;font-weight:bold`,
    "color:#555;font-weight:bold",
  ];

  if (data !== undefined) {
    console.log(badge, ...badgeStyles, data);
  } else {
    console.log(badge, ...badgeStyles);
  }
}

/**
 * Plain-text chat lifecycle trace (resume, turn completion, catch-up). These
 * fire on every normal turn, so they only print with `debug:chat` enabled.
 */
export function chatTrace(...args: unknown[]): void {
  if (!isEnabled()) return;
  console.log(...args);
}
