"use client";

import { create } from "zustand";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type LogLevel = "log" | "info" | "warn" | "error" | "debug";

export interface LogSegment {
  text: string;
  /** Console `%c` CSS text for this segment, when present. */
  style?: string;
}

export interface LogEntry {
  id: number;
  ts: number; // epoch ms
  level: LogLevel;
  /** Pre-rendered single-line text for display + copy. */
  text: string;
  /** Styled text spans parsed from console `%c` substitutions. */
  segments?: LogSegment[];
  /** Source URL/page when captured. */
  url?: string;
}

interface DebugLogStore {
  entries: LogEntry[];
  panelOpen: boolean;
  clear: () => void;
  setPanelOpen: (open: boolean) => void;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const RING_BUFFER_SIZE = 2000;
/** Cap per-entry rendered text. A single 235KB tool-calls JSON dump can
 *  freeze mobile Safari when the panel renders it inside a `<pre>`. We
 *  truncate at capture time so the buffer stays bounded. */
const MAX_ENTRY_CHARS = 4000;
const SERVER_FORWARD_LS_KEY = "bawthub-clog-server";
const FLUSH_DELAY_MS = 400;
const FLUSH_BATCH_MAX = 50;
/** How often we flush captured console entries into the reactive Zustand
 *  store. Pushing on every console.log freezes the main thread when the
 *  app is logging hundreds of times per second (chat tool activity etc.) —
 *  every push re-renders every subscriber. Batching to ~5Hz keeps the
 *  buffer fresh enough for a debug viewer without saturating React. */
const STORE_FLUSH_INTERVAL_MS = 200;

let nextId = 1;
let installed = false;

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const useDebugLogStore = create<DebugLogStore>((set) => ({
  entries: [],
  panelOpen: false,
  clear: () => set({ entries: [] }),
  setPanelOpen: (open) => set({ panelOpen: open }),
}));

// ---------------------------------------------------------------------------
// Batched ingestion — coalesces synchronous push bursts into ~5Hz store updates
// ---------------------------------------------------------------------------

let pendingPushes: Omit<LogEntry, "id">[] = [];
let storeFlushTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleStorePush(entry: Omit<LogEntry, "id">) {
  pendingPushes.push(entry);
  if (storeFlushTimer) return;
  storeFlushTimer = setTimeout(() => {
    storeFlushTimer = null;
    if (pendingPushes.length === 0) return;
    const batch = pendingPushes;
    pendingPushes = [];
    useDebugLogStore.setState((state) => {
      const combined = state.entries.concat(
        batch.map((e) => ({ id: nextId++, ...e })),
      );
      const trimmed =
        combined.length > RING_BUFFER_SIZE
          ? combined.slice(combined.length - RING_BUFFER_SIZE)
          : combined;
      return { entries: trimmed };
    });
  }, STORE_FLUSH_INTERVAL_MS);
}

// ---------------------------------------------------------------------------
// Argument formatting
// ---------------------------------------------------------------------------

/**
 * Render a single console arg as a one-line string. Mirrors what the browser
 * console shows when the panel is collapsed — objects become JSON, errors
 * become `name: message` plus the first stack frame, primitives stringify.
 */
function formatArg(arg: unknown): string {
  if (arg == null) return String(arg);
  if (typeof arg === "string") return arg;
  if (typeof arg === "number" || typeof arg === "boolean" || typeof arg === "bigint") {
    return String(arg);
  }
  if (arg instanceof Error) {
    const firstFrame = arg.stack?.split("\n").slice(1, 2).join("").trim();
    return `${arg.name}: ${arg.message}${firstFrame ? `  ${firstFrame}` : ""}`;
  }
  try {
    return JSON.stringify(arg, jsonReplacer, 2);
  } catch {
    return Object.prototype.toString.call(arg);
  }
}

function jsonReplacer(_key: string, value: unknown) {
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack };
  }
  if (value instanceof Map) return { __map: Array.from(value.entries()) };
  if (value instanceof Set) return { __set: Array.from(value.values()) };
  if (typeof value === "bigint") return value.toString() + "n";
  if (typeof value === "function") return `[Function ${value.name || "anonymous"}]`;
  return value;
}

function formatSubstitutionArg(token: string, arg: unknown): string {
  if (token === "%s") return String(arg);
  if (token === "%d" || token === "%i") {
    const value = typeof arg === "bigint" ? Number(arg) : parseInt(String(arg), 10);
    return Number.isNaN(value) ? "NaN" : String(value);
  }
  if (token === "%f") {
    const value = typeof arg === "bigint" ? Number(arg) : parseFloat(String(arg));
    return Number.isNaN(value) ? "NaN" : String(value);
  }
  return formatArg(arg);
}

interface FormattedArgs {
  text: string;
  segments?: LogSegment[];
}

function pushSegment(segments: LogSegment[], text: string, style?: string) {
  if (!text) return;
  const normalizedStyle = style || undefined;
  const last = segments[segments.length - 1];
  if (last && last.style === normalizedStyle) {
    last.text += text;
    return;
  }
  segments.push(normalizedStyle ? { text, style: normalizedStyle } : { text });
}

function truncateFormattedArgs(formatted: FormattedArgs): FormattedArgs {
  if (formatted.text.length <= MAX_ENTRY_CHARS) return formatted;

  const overflow = formatted.text.length - MAX_ENTRY_CHARS;
  const suffix = `\n…[truncated ${overflow.toLocaleString()} more chars]`;
  const text = `${formatted.text.slice(0, MAX_ENTRY_CHARS)}${suffix}`;

  if (!formatted.segments) return { text };

  const segments: LogSegment[] = [];
  let remaining = MAX_ENTRY_CHARS;
  for (const segment of formatted.segments) {
    if (remaining <= 0) break;
    const chunk = segment.text.slice(0, remaining);
    pushSegment(segments, chunk, segment.style);
    remaining -= chunk.length;
  }
  pushSegment(segments, suffix);
  return { text, segments };
}

function formatArgs(args: unknown[]): FormattedArgs {
  if (args.length === 0) return { text: "" };

  const segments: LogSegment[] = [];
  let nextArg = 1;

  if (typeof args[0] === "string") {
    const format = args[0];
    const tokenRe = /%[sdifoOc%]/g;
    let activeStyle: string | undefined;
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = tokenRe.exec(format))) {
      pushSegment(segments, format.slice(lastIndex, match.index), activeStyle);
      const token = match[0];
      if (token === "%%") {
        pushSegment(segments, "%", activeStyle);
        lastIndex = match.index + token.length;
        continue;
      }
      if (nextArg >= args.length) {
        pushSegment(segments, token, activeStyle);
        lastIndex = match.index + token.length;
        continue;
      }
      const arg = args[nextArg++];
      if (token === "%c") {
        activeStyle = typeof arg === "string" ? arg : undefined;
      } else {
        pushSegment(segments, formatSubstitutionArg(token, arg), activeStyle);
      }
      lastIndex = match.index + token.length;
    }

    pushSegment(segments, format.slice(lastIndex), activeStyle);
  } else {
    nextArg = 0;
  }

  const rest = args.slice(nextArg).map(formatArg).join(" ");
  if (rest) {
    if (segments.length > 0) pushSegment(segments, " ");
    pushSegment(segments, rest);
  }

  const text = segments.map((segment) => segment.text).join("");
  const hasStyledSegments = segments.some((segment) => Boolean(segment.style));
  return truncateFormattedArgs({ text, segments: hasStyledSegments ? segments : undefined });
}

// ---------------------------------------------------------------------------
// Server forwarding (opt-in)
// ---------------------------------------------------------------------------

let serverForwardEnabled = false;
const pendingForward: LogEntry[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function readServerForwardPref(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (new URLSearchParams(window.location.search).get("clog") === "1") {
      window.localStorage.setItem(SERVER_FORWARD_LS_KEY, "1");
      return true;
    }
    return window.localStorage.getItem(SERVER_FORWARD_LS_KEY) === "1";
  } catch {
    return false;
  }
}

export function setServerForwardEnabled(enabled: boolean): void {
  serverForwardEnabled = enabled;
  if (typeof window === "undefined") return;
  try {
    if (enabled) window.localStorage.setItem(SERVER_FORWARD_LS_KEY, "1");
    else window.localStorage.removeItem(SERVER_FORWARD_LS_KEY);
  } catch {
    // noop
  }
}

export function getServerForwardEnabled(): boolean {
  return serverForwardEnabled;
}

function scheduleFlush() {
  if (flushTimer || pendingForward.length === 0) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushForward();
  }, FLUSH_DELAY_MS);
}

async function flushForward() {
  if (pendingForward.length === 0) return;
  const batch = pendingForward.splice(0, FLUSH_BATCH_MAX);
  try {
    await fetch("/api/clog", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ua: typeof navigator !== "undefined" ? navigator.userAgent : "",
        entries: batch.map((e) => ({
          ts: e.ts,
          level: e.level,
          url: e.url,
          text: e.text,
        })),
      }),
      keepalive: true,
    });
  } catch {
    // dropped on network failure — don't retry, the local buffer is the source of truth
  }
  if (pendingForward.length > 0) scheduleFlush();
}

// ---------------------------------------------------------------------------
// Console patching
// ---------------------------------------------------------------------------

/**
 * Patch `console.{log,info,warn,error,debug}` and capture window errors
 * into a circular buffer. Idempotent — safe to call from any client boot
 * point. Captures continuously regardless of whether the viewer panel is open.
 */
export function installClientConsoleCapture(): void {
  if (typeof window === "undefined") return;
  if (installed) return;
  installed = true;

  serverForwardEnabled = readServerForwardPref();

  const levels: LogLevel[] = ["log", "info", "warn", "error", "debug"];

  for (const level of levels) {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      orig(...args);
      try {
        const formatted = formatArgs(args);
        const draft: Omit<LogEntry, "id"> = {
          ts: Date.now(),
          level,
          text: formatted.text,
          segments: formatted.segments,
          url: typeof location !== "undefined" ? location.pathname + location.search : undefined,
        };
        scheduleStorePush(draft);
        if (serverForwardEnabled) {
          pendingForward.push({ id: 0, ...draft });
          scheduleFlush();
        }
      } catch {
        // capture must never break logging
      }
    };
  }

  window.addEventListener("error", (e) => {
    const text = `window.error: ${e.message} @ ${e.filename}:${e.lineno}:${e.colno}`;
    const draft: Omit<LogEntry, "id"> = {
      ts: Date.now(),
      // The chat list resizes rows in the same frame on purpose (TASK-2813),
      // so this one notice on load is expected, not an error (TASK-2980).
      level: e.message === "ResizeObserver loop completed with undelivered notifications." ? "debug" : "error",
      text,
      url: location.pathname + location.search,
    };
    scheduleStorePush(draft);
    if (serverForwardEnabled) {
      pendingForward.push({ id: 0, ...draft });
      scheduleFlush();
    }
  });

  window.addEventListener("unhandledrejection", (e) => {
    const reason = (e as PromiseRejectionEvent).reason;
    const text = `unhandledrejection: ${formatArg(reason)}`;
    const draft: Omit<LogEntry, "id"> = {
      ts: Date.now(),
      level: "error",
      text,
      url: location.pathname + location.search,
    };
    scheduleStorePush(draft);
    if (serverForwardEnabled) {
      pendingForward.push({ id: 0, ...draft });
      scheduleFlush();
    }
  });

  // Best-effort flush on tab hide / unload.
  if (serverForwardEnabled) {
    window.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void flushForward();
    });
    window.addEventListener("pagehide", () => void flushForward());
  }
}
