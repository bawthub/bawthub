/**
 * scrollLockDiagnostics.ts — diagnostic instrumentation for the scroll lock bug.
 *
 * Detects and logs every scroll position change that happens while the lock
 * icon is visible (mode === "locked"). Captures enough context to identify
 * the culprit: stack traces, geometry snapshots, timing relative to user
 * gestures, anchor state, and whether streaming is active.
 *
 * Usage from browser console:
 *
 *   __scrollDiag.start()        — begin capturing
 *   __scrollDiag.stop()         — stop capturing
 *   __scrollDiag.dump()         — print all violations to console
 *   __scrollDiag.dumpAll()      — print ALL captured events (not just violations)
 *   __scrollDiag.summary()      — compact violation summary
 *   __scrollDiag.export()       — copy JSON to clipboard
 *   __scrollDiag.clear()        — reset captured data
 *   __scrollDiag.status()       — show current state
 *
 * A "violation" is any scroll position change while locked that was NOT
 * triggered by a user gesture (wheel/touch/key within the gesture window).
 * These are the events that cause the "screen moves while I'm reading" bug.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ScrollGeometry {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  bottomDistance: number;
}

interface AnchorInfo {
  /** data-msg-id of the anchor row, if detectable */
  anchorMsgId: string | null;
  /** Pixel offset of anchor row from container top */
  anchorOffset: number | null;
  /** Whether the anchor row is still in the DOM */
  anchorPresent: boolean;
}

interface DiagEvent {
  id: number;
  ts: number;
  /** Milliseconds since capture started */
  elapsed: number;
  /** Milliseconds since the previous event */
  delta: number;
  type: "scroll" | "wheel" | "touchmove" | "touchstart" | "touchend" | "keydown" | "resize-observed" | "raf-pin";
  /** Current scroll lock mode read from DOM */
  lockVisible: boolean;
  /** Whether the scroll-to-bottom button is visible */
  buttonVisible: boolean;
  geometry: ScrollGeometry;
  /** Change from previous scroll event */
  scrollTopDelta: number;
  scrollHeightDelta: number;
  /** Whether a user gesture happened recently (within 400ms) */
  recentGesture: boolean;
  /** Milliseconds since last user gesture, or null if none */
  msSinceGesture: number | null;
  /** Whether streaming is active (rAF loop running) */
  isStreaming: boolean;
  anchor: AnchorInfo;
  /** Stack trace (trimmed) — only captured for violations to keep perf sane */
  stack?: string;
  /** True if this is a violation: scroll moved while locked without user gesture */
  violation: boolean;
  /** Classification of the violation cause */
  violationType?: "anchor-restore" | "pin-to-bottom-while-locked" | "resize-shift" | "programmatic" | "unknown";
}

interface DiagState {
  active: boolean;
  startedAt: number;
  events: DiagEvent[];
  violations: DiagEvent[];
  lastScrollTop: number;
  lastScrollHeight: number;
  lastGestureAt: number;
  lastEventTs: number;
  nextId: number;
  cleanupFns: (() => void)[];
  /** MutationObserver for scrollTop writes via script (catches setAttribute etc.) */
  scrollWriteObserver: MutationObserver | null;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

const MAX_EVENTS = 5000;
const MAX_VIOLATIONS = 1000;
const USER_GESTURE_WINDOW = 400;

const state: DiagState = {
  active: false,
  startedAt: 0,
  events: [],
  violations: [],
  lastScrollTop: 0,
  lastScrollHeight: 0,
  lastGestureAt: 0,
  lastEventTs: 0,
  nextId: 1,
  cleanupFns: [],
  scrollWriteObserver: null,
};

// ---------------------------------------------------------------------------
// DOM queries
// ---------------------------------------------------------------------------

function getScrollContainer(): HTMLElement | null {
  // The scroll container has overflow-y-auto and is the parent of the
  // virtualizer content. Find it by the data attribute on message rows.
  const msgRow = document.querySelector("[data-msg-id]");
  if (msgRow) {
    // Walk up to find the scrollable container (2 levels: row → content → container)
    let el = msgRow.parentElement;
    while (el) {
      const style = getComputedStyle(el);
      if (style.overflowY === "auto" || style.overflowY === "scroll") {
        return el;
      }
      el = el.parentElement;
    }
  }
  // Fallback: look for the chat viewport's scroll container by class pattern
  return document.querySelector(".overflow-y-auto.overscroll-contain") as HTMLElement | null;
}

function isLockVisible(): boolean {
  // The lock badge is a cyan circle with a Lock icon rendered by ScrollToBottomButton
  // when isLocked === true. Check for the aria-label that says "Scroll locked".
  const btn = document.querySelector('[title*="Scroll locked"]') ??
    document.querySelector('[aria-label*="Scroll locked"]');
  return btn !== null;
}

function isScrollButtonVisible(): boolean {
  // The scroll-to-bottom button container
  const btn = document.querySelector('[title*="Scroll"]') ??
    document.querySelector('[aria-label*="Scroll"]');
  return btn !== null;
}

function isStreamingActive(): boolean {
  // Detect streaming: look for the streaming indicator or the stop button
  // The stop button appears during streaming; we also check for the
  // animated "thinking" or streaming indicators
  const stopBtn = document.querySelector('[aria-label*="Stop"]') ??
    document.querySelector('[title*="Stop"]') ??
    document.querySelector('button[class*="stop"]');
  // Also check for the presence of a streaming SSE connection indicator
  // or the pulsing dot that shows during streaming
  const streamingDot = document.querySelector('[class*="animate-pulse"]');
  return stopBtn !== null || streamingDot !== null;
}

function readGeometry(container: HTMLElement): ScrollGeometry {
  const { scrollTop, scrollHeight, clientHeight } = container;
  return {
    scrollTop,
    scrollHeight,
    clientHeight,
    bottomDistance: Math.max(0, scrollHeight - scrollTop - clientHeight),
  };
}

function readAnchorInfo(container: HTMLElement): AnchorInfo {
  // Find the topmost visible message row (same logic as scrollAnchor.ts)
  const containerTop = container.getBoundingClientRect().top;
  const rows = container.querySelectorAll<HTMLElement>("[data-msg-id]");
  let anchorMsgId: string | null = null;
  let anchorOffset: number | null = null;

  for (const row of rows) {
    const rowTop = row.getBoundingClientRect().top;
    const offset = rowTop - containerTop;
    if (offset >= -0.5) {
      anchorMsgId = row.dataset.msgId ?? null;
      anchorOffset = offset;
      break;
    }
    // Track as fallback
    anchorMsgId = row.dataset.msgId ?? null;
    anchorOffset = offset;
  }

  return {
    anchorMsgId,
    anchorOffset,
    anchorPresent: anchorMsgId !== null,
  };
}

// ---------------------------------------------------------------------------
// Violation classification
// ---------------------------------------------------------------------------

function classifyViolation(
  ev: Omit<DiagEvent, "violation" | "violationType">,
  prevGeometry: ScrollGeometry | null,
): DiagEvent["violationType"] {
  if (!prevGeometry) return "unknown";

  const scrollDelta = ev.scrollTopDelta;
  const heightDelta = ev.scrollHeightDelta;

  // If scrollHeight changed AND scrollTop changed by a similar amount,
  // this looks like an anchor restore (compensating for content growth)
  if (heightDelta !== 0 && Math.abs(scrollDelta) > 0 && Math.abs(scrollDelta) <= Math.abs(heightDelta) + 2) {
    return "anchor-restore";
  }

  // If scrollTop was set to scrollHeight (pinned to bottom while locked = bug)
  if (ev.geometry.bottomDistance < 5 && ev.geometry.scrollTop > 0) {
    return "pin-to-bottom-while-locked";
  }

  // If scrollHeight changed but scrollTop didn't change (content grew but
  // anchor didn't compensate — this shifts the viewport)
  if (heightDelta !== 0 && Math.abs(scrollDelta) < 1) {
    return "resize-shift";
  }

  // scrollTop changed without height change — something wrote scrollTop directly
  if (heightDelta === 0 && Math.abs(scrollDelta) > 0.5) {
    return "programmatic";
  }

  return "unknown";
}

// ---------------------------------------------------------------------------
// Capture engine
// ---------------------------------------------------------------------------

function captureStack(): string {
  const raw = new Error().stack ?? "";
  // Trim the first 2 frames (Error + captureStack) and keep 10 meaningful ones
  return raw
    .split("\n")
    .slice(2, 12)
    .map((line) => line.trim())
    .join("\n");
}

function record(
  type: DiagEvent["type"],
  container: HTMLElement,
  includeStack: boolean,
): DiagEvent | null {
  const now = Date.now();
  const geometry = readGeometry(container);
  const lockVis = isLockVisible();
  const buttonVis = isScrollButtonVisible();
  const streaming = isStreamingActive();
  const msSinceGesture = state.lastGestureAt > 0 ? now - state.lastGestureAt : null;
  const recentGesture = msSinceGesture !== null && msSinceGesture <= USER_GESTURE_WINDOW;
  const scrollTopDelta = geometry.scrollTop - state.lastScrollTop;
  const scrollHeightDelta = geometry.scrollHeight - state.lastScrollHeight;
  const anchor = readAnchorInfo(container);

  const isViolation =
    lockVis &&
    type === "scroll" &&
    Math.abs(scrollTopDelta) > 0.5 &&
    !recentGesture;

  const ev: DiagEvent = {
    id: state.nextId++,
    ts: now,
    elapsed: now - state.startedAt,
    delta: state.lastEventTs > 0 ? now - state.lastEventTs : 0,
    type,
    lockVisible: lockVis,
    buttonVisible: buttonVis,
    geometry,
    scrollTopDelta,
    scrollHeightDelta,
    recentGesture,
    msSinceGesture,
    isStreaming: streaming,
    anchor,
    violation: isViolation,
  };

  if (isViolation) {
    ev.violationType = classifyViolation(
      ev,
      { scrollTop: state.lastScrollTop, scrollHeight: state.lastScrollHeight, clientHeight: geometry.clientHeight, bottomDistance: 0 },
    );
    ev.stack = captureStack();
  } else if (includeStack) {
    ev.stack = captureStack();
  }

  // Update tracking state
  if (type === "scroll") {
    state.lastScrollTop = geometry.scrollTop;
    state.lastScrollHeight = geometry.scrollHeight;
  }
  state.lastEventTs = now;

  // Store
  if (state.events.length >= MAX_EVENTS) {
    state.events.splice(0, Math.floor(MAX_EVENTS / 4));
  }
  state.events.push(ev);

  if (isViolation) {
    if (state.violations.length >= MAX_VIOLATIONS) {
      state.violations.splice(0, Math.floor(MAX_VIOLATIONS / 4));
    }
    state.violations.push(ev);

    // Log violations immediately with styled console output
    const prefix = `%c[SCROLL VIOLATION #${state.violations.length}]%c`;
    const styles = [
      "background:#dc2626;color:white;padding:2px 6px;border-radius:3px;font-weight:bold",
      "",
    ];
    console.warn(
      `${prefix} scrollTop ${scrollTopDelta > 0 ? "+" : ""}${scrollTopDelta.toFixed(1)}px while LOCKED` +
      ` | type=${ev.violationType}` +
      ` | scrollHeight Δ${scrollHeightDelta > 0 ? "+" : ""}${scrollHeightDelta}` +
      ` | bottomDist=${geometry.bottomDistance.toFixed(0)}` +
      ` | streaming=${streaming}` +
      ` | anchor=${anchor.anchorMsgId ?? "none"}` +
      ` | msSinceGesture=${msSinceGesture ?? "never"}`,
      ...styles,
    );
    if (ev.stack) {
      console.groupCollapsed("  ↳ stack trace");
      console.log(ev.stack);
      console.groupEnd();
    }
  }

  return ev;
}

function noteGesture() {
  state.lastGestureAt = Date.now();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function start() {
  if (state.active) {
    console.log("[scrollDiag] Already running. Use __scrollDiag.stop() first.");
    return;
  }

  const container = getScrollContainer();
  if (!container) {
    console.error("[scrollDiag] Could not find scroll container. Are you on a chat page?");
    return;
  }

  state.active = true;
  state.startedAt = Date.now();
  state.lastEventTs = 0;
  state.lastScrollTop = container.scrollTop;
  state.lastScrollHeight = container.scrollHeight;
  state.lastGestureAt = 0;
  state.nextId = 1;
  state.events = [];
  state.violations = [];
  state.cleanupFns = [];

  // --- Scroll events (the main signal) ---
  const onScroll = () => record("scroll", container, false);
  container.addEventListener("scroll", onScroll, { passive: true });
  state.cleanupFns.push(() => container.removeEventListener("scroll", onScroll));

  // --- User gesture detection (mirrors useChatScrollLock's intent detection) ---
  const onWheel = () => {
    noteGesture();
    record("wheel", container, false);
  };
  container.addEventListener("wheel", onWheel, { passive: true, capture: true });
  state.cleanupFns.push(() => container.removeEventListener("wheel", onWheel, true));

  const onTouchStart = () => {
    record("touchstart", container, false);
  };
  container.addEventListener("touchstart", onTouchStart, { passive: true, capture: true });
  state.cleanupFns.push(() => container.removeEventListener("touchstart", onTouchStart, true));

  const onTouchMove = () => {
    noteGesture();
    record("touchmove", container, false);
  };
  container.addEventListener("touchmove", onTouchMove, { passive: true, capture: true });
  state.cleanupFns.push(() => container.removeEventListener("touchmove", onTouchMove, true));

  const onTouchEnd = () => {
    // Extend gesture window for touch momentum (matches TOUCH_MOMENTUM_WINDOW_MS = 1500)
    state.lastGestureAt = Date.now() + 1100; // effectively 1500ms from now
    record("touchend", container, false);
  };
  container.addEventListener("touchend", onTouchEnd, { passive: true, capture: true });
  state.cleanupFns.push(() => container.removeEventListener("touchend", onTouchEnd, true));

  const onKeyDown = (e: KeyboardEvent) => {
    const scrollKeys = ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "];
    if (scrollKeys.includes(e.key)) {
      noteGesture();
      record("keydown", container, false);
    }
  };
  window.addEventListener("keydown", onKeyDown, true);
  state.cleanupFns.push(() => window.removeEventListener("keydown", onKeyDown, true));

  // --- ResizeObserver on the content wrapper (same target as useChatScrollLock) ---
  const content = container.firstElementChild as HTMLElement | null;
  if (content) {
    const ro = new ResizeObserver(() => {
      record("resize-observed", container, false);
    });
    ro.observe(content);
    state.cleanupFns.push(() => ro.disconnect());
  }

  // --- Monitor rAF pin calls by watching for the characteristic pattern:
  //     scrollTop jumps to scrollHeight while following/streaming ---
  // (Detected via the scroll event + streaming flag — no separate hook needed)

  const geo = readGeometry(container);
  console.log(
    `%c[scrollDiag]%c Started. Container: ${container.className.slice(0, 60)}…\n` +
    `  scrollTop=${geo.scrollTop.toFixed(0)} scrollHeight=${geo.scrollHeight} clientHeight=${geo.clientHeight}\n` +
    `  Lock visible: ${isLockVisible()} | Streaming: ${isStreamingActive()}\n` +
    `  Watching for scroll violations while locked…`,
    "background:#059669;color:white;padding:2px 6px;border-radius:3px;font-weight:bold",
    "",
  );
}

function stop() {
  if (!state.active) {
    console.log("[scrollDiag] Not running.");
    return;
  }
  for (const fn of state.cleanupFns) fn();
  state.cleanupFns = [];
  state.active = false;

  console.log(
    `%c[scrollDiag]%c Stopped. Captured ${state.events.length} events, ${state.violations.length} violations.\n` +
    `  Use __scrollDiag.dump() to see violations, __scrollDiag.export() to copy JSON.`,
    "background:#d97706;color:white;padding:2px 6px;border-radius:3px;font-weight:bold",
    "",
  );
}

function dump() {
  if (state.violations.length === 0) {
    console.log("[scrollDiag] No violations captured.");
    return;
  }
  console.log(`%c[scrollDiag] ${state.violations.length} violations:`, "font-weight:bold;font-size:14px");
  for (const v of state.violations) {
    const dir = v.scrollTopDelta > 0 ? "↓" : "↑";
    console.groupCollapsed(
      `%c#${v.id}%c ${dir} ${Math.abs(v.scrollTopDelta).toFixed(1)}px | ${v.violationType} | +${v.elapsed}ms | streaming=${v.isStreaming}`,
      "background:#dc2626;color:white;padding:1px 4px;border-radius:2px",
      "",
    );
    console.table({
      scrollTop: v.geometry.scrollTop.toFixed(1),
      scrollTopDelta: v.scrollTopDelta.toFixed(1),
      scrollHeight: v.geometry.scrollHeight,
      scrollHeightDelta: v.scrollHeightDelta,
      bottomDistance: v.geometry.bottomDistance.toFixed(1),
      msSinceGesture: v.msSinceGesture ?? "never",
      anchorMsgId: v.anchor.anchorMsgId ?? "none",
      anchorOffset: v.anchor.anchorOffset?.toFixed(1) ?? "n/a",
      isStreaming: v.isStreaming,
      violationType: v.violationType,
    });
    if (v.stack) {
      console.log("Stack:\n" + v.stack);
    }
    console.groupEnd();
  }
}

function dumpAll() {
  if (state.events.length === 0) {
    console.log("[scrollDiag] No events captured.");
    return;
  }
  console.log(`%c[scrollDiag] ${state.events.length} total events (${state.violations.length} violations):`, "font-weight:bold");

  // Group by time windows
  const events = state.events;
  for (const ev of events) {
    const marker = ev.violation ? "🔴" : ev.type === "scroll" ? "📜" : "👆";
    const lockStr = ev.lockVisible ? "🔒" : "🔓";
    console.log(
      `${marker} +${ev.elapsed}ms ${lockStr} ${ev.type.padEnd(16)} scrollTop=${ev.geometry.scrollTop.toFixed(0).padStart(6)} Δ${(ev.scrollTopDelta >= 0 ? "+" : "") + ev.scrollTopDelta.toFixed(1).padStart(7)} | height=${ev.geometry.scrollHeight} Δ${ev.scrollHeightDelta >= 0 ? "+" : ""}${ev.scrollHeightDelta} | bottom=${ev.geometry.bottomDistance.toFixed(0).padStart(5)} | gesture=${ev.recentGesture ? "yes" : "no "}${ev.violation ? ` | ⚠️ ${ev.violationType}` : ""}`,
    );
  }
}

function summary() {
  if (state.violations.length === 0) {
    console.log("[scrollDiag] No violations to summarize.");
    return;
  }

  const byType: Record<string, DiagEvent[]> = {};
  for (const v of state.violations) {
    const t = v.violationType ?? "unknown";
    (byType[t] ??= []).push(v);
  }

  const totalDuration = state.events.length > 0
    ? state.events[state.events.length - 1].elapsed
    : 0;

  console.log(
    `%c[scrollDiag] Violation Summary%c\n` +
    `  Duration: ${(totalDuration / 1000).toFixed(1)}s | Events: ${state.events.length} | Violations: ${state.violations.length}\n` +
    `  Rate: ${(state.violations.length / Math.max(1, totalDuration / 1000)).toFixed(2)}/sec\n`,
    "font-weight:bold;font-size:14px",
    "",
  );

  console.log("By type:");
  for (const [type, events] of Object.entries(byType)) {
    const avgDelta = events.reduce((s, e) => s + Math.abs(e.scrollTopDelta), 0) / events.length;
    const streamingCount = events.filter((e) => e.isStreaming).length;
    console.log(
      `  ${type}: ${events.length} (avg Δ${avgDelta.toFixed(1)}px, ${streamingCount}/${events.length} during streaming)`,
    );
  }

  // Find the most common anchor at violation time
  const anchorCounts: Record<string, number> = {};
  for (const v of state.violations) {
    const key = v.anchor.anchorMsgId ?? "(none)";
    anchorCounts[key] = (anchorCounts[key] ?? 0) + 1;
  }
  const topAnchors = Object.entries(anchorCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);
  if (topAnchors.length > 0) {
    console.log("\nMost common anchor at violation time:");
    for (const [msgId, count] of topAnchors) {
      console.log(`  ${msgId}: ${count} violations`);
    }
  }

  // Time clustering — find bursts
  const bursts: { start: number; end: number; count: number }[] = [];
  let currentBurst: typeof bursts[number] | null = null;
  for (const v of state.violations) {
    if (!currentBurst || v.ts - currentBurst.end > 500) {
      if (currentBurst) bursts.push(currentBurst);
      currentBurst = { start: v.ts, end: v.ts, count: 1 };
    } else {
      currentBurst.end = v.ts;
      currentBurst.count++;
    }
  }
  if (currentBurst) bursts.push(currentBurst);

  if (bursts.length > 0) {
    console.log(`\nViolation bursts (>500ms gap = new burst): ${bursts.length} bursts`);
    for (const b of bursts.slice(0, 10)) {
      const elapsed = b.start - state.startedAt;
      const duration = b.end - b.start;
      console.log(
        `  +${(elapsed / 1000).toFixed(1)}s: ${b.count} violations over ${duration}ms`,
      );
    }
  }
}

function exportData() {
  const data = {
    startedAt: state.startedAt,
    userAgent: navigator.userAgent,
    url: location.href,
    totalEvents: state.events.length,
    totalViolations: state.violations.length,
    violations: state.violations,
    // Include the 20 events before and after each violation for context
    contextWindows: state.violations.map((v) => {
      const idx = state.events.indexOf(v);
      const windowStart = Math.max(0, idx - 20);
      const windowEnd = Math.min(state.events.length, idx + 21);
      return state.events.slice(windowStart, windowEnd);
    }),
  };

  const json = JSON.stringify(data, null, 2);
  if (navigator.clipboard) {
    navigator.clipboard.writeText(json).then(
      () => console.log(`[scrollDiag] ${json.length} chars copied to clipboard.`),
      () => {
        console.log("[scrollDiag] Clipboard write failed. Logging to console:");
        console.log(json);
      },
    );
  } else {
    console.log("[scrollDiag] No clipboard API. Full JSON:");
    console.log(json);
  }
}

function clear() {
  state.events = [];
  state.violations = [];
  state.nextId = 1;
  console.log("[scrollDiag] Cleared.");
}

function status() {
  const container = getScrollContainer();
  const geo = container ? readGeometry(container) : null;
  console.log(
    `%c[scrollDiag] Status%c\n` +
    `  Active: ${state.active}\n` +
    `  Events: ${state.events.length} | Violations: ${state.violations.length}\n` +
    `  Lock visible: ${isLockVisible()} | Streaming: ${isStreamingActive()}\n` +
    `  Container found: ${!!container}\n` +
    (geo
      ? `  scrollTop=${geo.scrollTop.toFixed(0)} scrollHeight=${geo.scrollHeight} clientHeight=${geo.clientHeight} bottomDist=${geo.bottomDistance.toFixed(0)}`
      : "  (no geometry)"),
    "font-weight:bold",
    "",
  );
}

// ---------------------------------------------------------------------------
// Install on window
// ---------------------------------------------------------------------------

export function installScrollLockDiagnostics(): void {
  if (typeof window === "undefined") return;
  const api = { start, stop, dump, dumpAll, summary, export: exportData, clear, status };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window as any).__scrollDiag = api;
}
