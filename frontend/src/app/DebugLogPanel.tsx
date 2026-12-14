"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  Bug,
  CheckCircle2,
  Cloud,
  CloudOff,
  Copy,
  Filter,
  Trash2,
  X,
} from "lucide-react";
import {
  getServerForwardEnabled,
  setServerForwardEnabled,
  useDebugLogStore,
  type LogEntry,
  type LogLevel,
} from "@/lib/clientConsoleLog";

/** "issues" = warn + error; the default, so chatty log/info traces (the chat
 *  debug-log SSE stream) don't bury real problems. */
type LevelFilter = LogLevel | "all" | "issues";

const LEVEL_FILTER_KEY = "debugLogPanel:levelFilter";
const DEFAULT_LEVEL_FILTER: LevelFilter = "issues";

function readLevelFilter(): LevelFilter {
  try {
    const saved = localStorage.getItem(LEVEL_FILTER_KEY);
    if (saved && LEVEL_OPTIONS.some((o) => o.value === saved)) return saved as LevelFilter;
  } catch { /* Storage may be unavailable in private browsing. */ }
  return DEFAULT_LEVEL_FILTER;
}

function matchesLevel(filter: LevelFilter, level: LogLevel): boolean {
  if (filter === "all") return true;
  if (filter === "issues") return level === "warn" || level === "error";
  return level === filter;
}

/** Default number of most-recent rows to render. Mobile Safari freezes when
 *  asked to render hundreds of `<pre>` blocks at once, so we window by default
 *  and let the user opt into showing more via the "Show all" affordance. */
const DEFAULT_RENDER_WINDOW = 200;

/** Stable empty array for the closed-panel selector — same reference every
 *  render so Zustand doesn't trigger re-renders when the underlying buffer
 *  updates while the panel is closed. */
const EMPTY_ENTRIES: LogEntry[] = [];

/**
 * Level styles. `row` is the full-row background tint (Chrome devtools style:
 * info has no tint by default in Chrome but warn/error use yellow/red bands
 * — we extend that to all levels with subtle slate/cyan/violet bands so
 * eye-scan filtering works). `stripe` is a 3px left edge in the level
 * color, `chip` is the inline LOG/WARN badge, `text` is the message tone.
 */
const LEVEL_TONE: Record<
  LogLevel,
  { row: string; stripe: string; dot: string; text: string; chip: string }
> = {
  log: {
    row: "bg-transparent",
    stripe: "bg-transparent",
    dot: "bg-slate-300",
    text: "text-white/85",
    chip: "border-white/15 bg-white/[0.04] text-white/70",
  },
  info: {
    row: "bg-cyan-500/[0.05]",
    stripe: "bg-cyan-400/60",
    dot: "bg-cyan-300",
    text: "text-cyan-100/95",
    chip: "border-cyan-300/30 bg-cyan-400/10 text-cyan-200/85",
  },
  warn: {
    row: "bg-amber-500/[0.10]",
    stripe: "bg-amber-400/70",
    dot: "bg-amber-300",
    text: "text-amber-100/95",
    chip: "border-amber-300/30 bg-amber-400/10 text-amber-200/85",
  },
  error: {
    row: "bg-rose-500/[0.13]",
    stripe: "bg-rose-400/85",
    dot: "bg-rose-400",
    text: "text-rose-100",
    chip: "border-rose-400/35 bg-rose-500/15 text-rose-200/95",
  },
  debug: {
    row: "bg-violet-500/[0.06]",
    stripe: "bg-violet-400/55",
    dot: "bg-violet-300",
    text: "text-violet-100/90",
    chip: "border-violet-300/30 bg-violet-400/10 text-violet-200/85",
  },
};

const LEVEL_OPTIONS: { value: LevelFilter; label: string }[] = [
  { value: "issues", label: "Issues" },
  { value: "all", label: "All" },
  { value: "log", label: "Log" },
  { value: "info", label: "Info" },
  { value: "warn", label: "Warn" },
  { value: "error", label: "Error" },
  { value: "debug", label: "Debug" },
];

const CONSOLE_STYLE_PROPS: Record<string, keyof CSSProperties> = {
  background: "background",
  "background-color": "backgroundColor",
  color: "color",
  padding: "padding",
  "border-radius": "borderRadius",
  border: "border",
  "font-weight": "fontWeight",
  "font-style": "fontStyle",
  "text-decoration": "textDecoration",
};

const consoleStyleCache = new Map<string, CSSProperties>();

function consoleCssToReactStyle(styleText: string | undefined): CSSProperties | undefined {
  if (!styleText) return undefined;
  const cached = consoleStyleCache.get(styleText);
  if (cached) return cached;

  const style: CSSProperties = {};
  for (const declaration of styleText.split(";")) {
    const idx = declaration.indexOf(":");
    if (idx === -1) continue;
    const rawName = declaration.slice(0, idx).trim().toLowerCase();
    const value = declaration.slice(idx + 1).trim();
    const prop = CONSOLE_STYLE_PROPS[rawName];
    if (!prop || !value) continue;
    (style as Record<string, string>)[prop as string] = value;
  }

  consoleStyleCache.set(styleText, style);
  return style;
}

/** Compact `HH:MM:SS` for the row gutter. */
function formatTimeCompact(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

/** Full `HH:MM:SS.mmm` — used in title hover and copy output. */
function formatTimeFull(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${ms}`;
}

function entryToText(entry: LogEntry): string {
  return `${formatTimeFull(entry.ts)} [${entry.level}] ${entry.url ?? ""} — ${entry.text}`;
}

export default function DebugLogPanel() {
  const panelOpen = useDebugLogStore((s) => s.panelOpen);
  const setPanelOpen = useDebugLogStore((s) => s.setPanelOpen);
  // Only subscribe to the entries array when the panel is open. While
  // closed, return a stable empty-array reference so the buffer can churn
  // (5Hz from the throttled push flush) without triggering re-renders here.
  const entries = useDebugLogStore((s) => (s.panelOpen ? s.entries : EMPTY_ENTRIES));
  const clear = useDebugLogStore((s) => s.clear);

  const [filter, setFilterState] = useState<LevelFilter>(readLevelFilter);
  const setFilter = useCallback((next: LevelFilter) => {
    setFilterState(next);
    try { localStorage.setItem(LEVEL_FILTER_KEY, next); } catch { /* private browsing */ }
  }, []);
  const [query, setQuery] = useState("");
  const [paused, setPaused] = useState(false);
  const [forwarding, setForwarding] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedLast, setCopiedLast] = useState(false);
  const [cleared, setCleared] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyLastResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Sync forwarding pref from lib (it reads from localStorage on init).
  // Also reset the render-window toggle when the panel re-opens so each
  // open starts with the safe windowed view, not the unbounded one. We diff
  // panelOpen during render to avoid the cascading useEffect → setState that
  // react-hooks/set-state-in-effect rejects.
  const [prevPanelOpen, setPrevPanelOpen] = useState(panelOpen);
  if (prevPanelOpen !== panelOpen) {
    setPrevPanelOpen(panelOpen);
    if (panelOpen) {
      setForwarding(getServerForwardEnabled());
      setShowAll(false);
    }
  }

  // Esc closes.
  useEffect(() => {
    if (!panelOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPanelOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panelOpen, setPanelOpen]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (!matchesLevel(filter, e.level)) return false;
      if (q && !e.text.toLowerCase().includes(q) && !(e.url ?? "").toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [entries, filter, query]);

  // Render windowing: only show the latest N rows by default. The full
  // filtered list still drives counts + copy-all + filtering — we just keep
  // DOM size bounded so the panel doesn't freeze on mobile when the buffer
  // fills with verbose entries.
  const visible = useMemo(() => {
    if (showAll || filtered.length <= DEFAULT_RENDER_WINDOW) return filtered;
    return filtered.slice(filtered.length - DEFAULT_RENDER_WINDOW);
  }, [filtered, showAll]);
  const hiddenCount = filtered.length - visible.length;

  // Auto-scroll to bottom when new entries arrive (unless paused or user scrolled up).
  useEffect(() => {
    if (paused) return;
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [visible, paused]);

  const counts = useMemo(() => {
    const c = { log: 0, info: 0, warn: 0, error: 0, debug: 0, total: entries.length };
    for (const e of entries) c[e.level]++;
    return c;
  }, [entries]);

  const handleCopyAll = useCallback(async () => {
    const text = filtered.map(entryToText).join("\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      if (copyResetTimer.current) clearTimeout(copyResetTimer.current);
      copyResetTimer.current = setTimeout(() => setCopied(false), 1400);
    } catch {
      // Fallback: select-all in a temp textarea
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        setCopied(true);
        if (copyResetTimer.current) clearTimeout(copyResetTimer.current);
        copyResetTimer.current = setTimeout(() => setCopied(false), 1400);
      } catch {
        // give up — text is on screen so user can long-press select
      }
      document.body.removeChild(ta);
    }
  }, [filtered]);

  /** Copy just the most recent N filtered entries — fast escape hatch for
   *  mobile where long-press selecting hundreds of rows is unworkable.
   *  Uses the same clipboard fallback ladder as `handleCopyAll`. */
  const handleCopyLastN = useCallback(async (n: number) => {
    const slice = filtered.slice(-n);
    if (slice.length === 0) return;
    const text = slice.map(entryToText).join("\n");
    const flashCopied = () => {
      setCopiedLast(true);
      if (copyLastResetTimer.current) clearTimeout(copyLastResetTimer.current);
      copyLastResetTimer.current = setTimeout(() => setCopiedLast(false), 1400);
    };
    try {
      await navigator.clipboard.writeText(text);
      flashCopied();
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        flashCopied();
      } catch {
        // user can long-press the on-screen rows as a last resort
      }
      document.body.removeChild(ta);
    }
  }, [filtered]);

  const handleCopyEntry = useCallback(async (entry: LogEntry) => {
    try {
      await navigator.clipboard.writeText(entryToText(entry));
    } catch {
      // noop
    }
  }, []);

  const handleClear = useCallback(() => {
    clear();
    setCleared(true);
    if (clearResetTimer.current) clearTimeout(clearResetTimer.current);
    clearResetTimer.current = setTimeout(() => setCleared(false), 1200);
  }, [clear]);

  const handleToggleForward = useCallback(() => {
    const next = !forwarding;
    setServerForwardEnabled(next);
    setForwarding(next);
  }, [forwarding]);

  if (!panelOpen) return null;
  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[300] flex items-stretch justify-stretch sm:items-center sm:justify-center sm:p-6"
      style={{ background: "rgba(2,6,23,0.66)", backdropFilter: "blur(6px)" }}
      onClick={(e) => {
        if (e.target === e.currentTarget) setPanelOpen(false);
      }}
    >
      <div
        role="dialog"
        aria-label="Debug log viewer"
        className="flex max-h-full min-h-0 w-full flex-col overflow-hidden border border-cyan-200/20 bg-slate-950/95 text-white shadow-[0_24px_64px_rgba(2,6,23,0.6)] sm:max-w-3xl sm:rounded-2xl sm:border"
        style={{
          background:
            "radial-gradient(120% 180% at 20% 0%, rgba(244,114,182,0.05), transparent 36%), radial-gradient(95% 130% at 82% 100%, rgba(0,240,255,0.04), transparent 42%), linear-gradient(180deg, rgba(5,5,15,0.97) 0%, rgba(16,8,42,0.92) 100%)",
        }}
      >
        {/* Header */}
        <header className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2 sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className="inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg"
              style={{
                background:
                  "radial-gradient(circle at 30% 30%, rgba(244,114,182,0.4), rgba(168,85,247,0.18) 60%, rgba(15,23,42,0.3) 100%)",
                boxShadow: "inset 0 0 0 1px rgba(244,114,182,0.18)",
              }}
            >
              <Bug size={14} className="text-rose-200/90" />
            </span>
            <div className="min-w-0">
              <div className="text-caption font-semibold uppercase tracking-[0.16em] text-white/45">
                Debug Console
              </div>
              <div className="truncate text-label font-medium text-white/90">
                {counts.total} captured
                <span className="ml-2 text-white/45">
                  ·{" "}
                  {counts.error === 0 && counts.warn === 0 ? (
                    "no issues"
                  ) : (
                    <>
                      {counts.error > 0 ? (
                        <span className="text-rose-300/90">
                          {counts.error} {counts.error === 1 ? "error" : "errors"}
                        </span>
                      ) : null}
                      {counts.error > 0 && counts.warn > 0 ? " · " : null}
                      {counts.warn > 0 ? (
                        <span className="text-amber-200/90">
                          {counts.warn} {counts.warn === 1 ? "warning" : "warnings"}
                        </span>
                      ) : null}
                    </>
                  )}
                </span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setPanelOpen(false)}
            className="touch-target inline-flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-lg text-white/65 transition hover:bg-white/[0.06] hover:text-white"
            aria-label="Close debug console"
          >
            <X size={18} />
          </button>
        </header>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-white/8 bg-white/[0.015] px-3 py-2 sm:px-4">
          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.02] p-0.5">
            {LEVEL_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setFilter(opt.value)}
                className={`rounded-md px-2 py-1 text-caption font-medium transition ${
                  filter === opt.value
                    ? "bg-cyan-500/15 text-cyan-100 shadow-[inset_0_0_0_1px_rgba(34,211,238,0.25)]"
                    : "text-white/55 hover:text-white/85"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="relative flex min-w-[10rem] flex-1 items-center">
            <Filter size={12} className="absolute left-2 text-white/35" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter…"
              className="min-w-0 flex-1 rounded-lg border border-white/10 bg-white/[0.03] py-1.5 pl-7 pr-2 text-caption text-white/90 outline-none placeholder:text-white/25 focus:border-cyan-300/30 focus:bg-white/[0.05]"
            />
          </div>

          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            className={`rounded-lg border px-2 py-1.5 text-caption font-medium transition ${
              paused
                ? "border-amber-300/35 bg-amber-400/10 text-amber-200"
                : "border-white/10 bg-white/[0.03] text-white/70 hover:text-white"
            }`}
            title="Pause auto-scroll"
          >
            {paused ? "Resume" : "Pause"}
          </button>
        </div>

        {/* Log list */}
        <div
          ref={listRef}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-black/20 font-mono text-caption leading-snug sm:text-caption"
          onScroll={(e) => {
            const el = e.currentTarget;
            const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
            if (!atBottom) setPaused(true);
          }}
        >
          {filtered.length === 0 ? (
            <div className="flex h-full min-h-[140px] items-center justify-center px-6 text-center text-caption text-white/45">
              {entries.length === 0
                ? "No logs captured yet. Console output from anywhere in the app will appear here."
                : filter === "issues" && !query.trim()
                  ? `No warnings or errors. Choose All to see the other ${entries.length.toLocaleString()} entries.`
                  : "No entries match the current filter."}
            </div>
          ) : (
            <ul className="divide-y divide-white/5">
              {hiddenCount > 0 ? (
                <li className="flex items-center justify-between gap-2 bg-white/[0.02] px-3 py-1.5 text-caption text-white/55 sm:px-4">
                  <span>
                    Showing latest {visible.length.toLocaleString()} of{" "}
                    {filtered.length.toLocaleString()} — {hiddenCount.toLocaleString()} older hidden
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAll(true)}
                    className="rounded-md border border-white/15 bg-white/[0.04] px-2 py-1 text-caption font-medium text-white/80 transition hover:border-cyan-300/30 hover:bg-cyan-500/10 hover:text-cyan-100"
                  >
                    Show all
                  </button>
                </li>
              ) : null}
              {visible.map((entry) => {
                const tone = LEVEL_TONE[entry.level];
                return (
                  <li
                    key={entry.id}
                    className={`group relative flex gap-2 py-1 pl-3 pr-2 sm:pl-4 sm:pr-3 ${tone.row}`}
                  >
                    {/* Left edge stripe — Chrome-style level indicator */}
                    <span
                      className={`pointer-events-none absolute left-0 top-0 bottom-0 w-[3px] ${tone.stripe}`}
                      aria-hidden
                    />
                    <div className="flex w-[3.7rem] flex-shrink-0 flex-col items-start gap-0.5 pt-[1px]">
                      <span
                        className="text-caption tabular-nums leading-none text-white/40"
                        title={formatTimeFull(entry.ts)}
                      >
                        {formatTimeCompact(entry.ts)}
                      </span>
                      <span
                        className={`inline-flex h-3.5 max-w-full items-center rounded border px-1 text-caption font-semibold uppercase leading-none tracking-[0.08em] ${tone.chip}`}
                      >
                        <span className={`mr-1 inline-block h-1 w-1 flex-shrink-0 rounded-full ${tone.dot}`} />
                        <span className="truncate">{entry.level}</span>
                      </span>
                    </div>
                    <pre
                      className={`min-w-0 flex-1 whitespace-pre-wrap break-words leading-snug ${tone.text}`}
                      style={{ fontFamily: "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)" }}
                    >
                      {entry.segments?.length
                        ? entry.segments.map((segment, index) => (
                            <span key={index} style={consoleCssToReactStyle(segment.style)}>
                              {segment.text}
                            </span>
                          ))
                        : entry.text}
                      {entry.url ? (
                        <span className="ml-2 text-caption text-white/30">@{entry.url}</span>
                      ) : null}
                    </pre>
                    <button
                      type="button"
                      onClick={() => void handleCopyEntry(entry)}
                      className="invisible mt-0.5 flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md text-white/45 transition hover:bg-white/[0.06] hover:text-white group-hover:visible"
                      aria-label="Copy this entry"
                      title="Copy entry"
                    >
                      <Copy size={11} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Footer actions */}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-white/[0.02] px-3 py-2 sm:px-4">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopyAll()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-300/25 bg-cyan-500/[0.08] px-2.5 py-1.5 text-caption font-medium text-cyan-100 transition hover:border-cyan-300/45 hover:bg-cyan-500/[0.14]"
            >
              {copied ? <CheckCircle2 size={13} /> : <Copy size={13} />}
              <span>{copied ? "Copied" : `Copy ${filtered.length}`}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopyLastN(5)}
              disabled={filtered.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-300/20 bg-cyan-500/[0.04] px-2.5 py-1.5 text-caption font-medium text-cyan-100/85 transition hover:border-cyan-300/40 hover:bg-cyan-500/[0.10] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-cyan-300/20 disabled:hover:bg-cyan-500/[0.04]"
              title="Copy the last 5 filtered entries to clipboard"
            >
              {copiedLast ? <CheckCircle2 size={13} /> : <Copy size={13} />}
              <span>{copiedLast ? "Copied" : "Copy last 5"}</span>
            </button>
            <button
              type="button"
              onClick={handleClear}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-caption font-medium text-white/75 transition hover:border-rose-300/30 hover:bg-rose-500/[0.08] hover:text-rose-100"
            >
              {cleared ? <CheckCircle2 size={13} /> : <Trash2 size={13} />}
              <span>{cleared ? "Cleared" : "Clear"}</span>
            </button>
          </div>
          <button
            type="button"
            onClick={handleToggleForward}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-caption font-medium transition ${
              forwarding
                ? "border-emerald-300/35 bg-emerald-400/10 text-emerald-100"
                : "border-white/10 bg-white/[0.03] text-white/55 hover:text-white/85"
            }`}
            title={
              forwarding
                ? "Forwarding new logs to /api/clog (server-side ring buffer)"
                : "Local capture only — toggle on to also POST logs to /api/clog"
            }
          >
            {forwarding ? <Cloud size={13} /> : <CloudOff size={13} />}
            <span>{forwarding ? "Server: on" : "Server: off"}</span>
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
