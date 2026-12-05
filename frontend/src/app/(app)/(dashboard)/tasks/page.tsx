"use client";

export const dynamic = "force-dynamic";

/**
 * Relay — the perpetual progress page.
 *
 * Two-column layout on sm+:
 *   Left:  bot status cards — one per bot, showing latest prompt + last bot
 *          response, in the chosen sort (bot bar order or Modified).
 *   Right: action cards (reviews, failed, queued, questions, idle bots)
 *
 * On mobile (<640px): single column, actions on top, bot cards below.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useBotColors } from "@/app/chat/useBotColors";
import { useTimelineData, ageLabel, type TimelineEntry as TEntry } from "./_components/useTimelineData";
import TimelineEntry from "./_components/TimelineEntry";
import { groupRelayTimes } from "./_components/relayTimeGroups";
import { relayGridLayout, sortRelayEntries, type RelayGridDims } from "./_components/relayGrid";
import { sortBySavedOrder, useBotOrder } from "@/lib/botOrder";
import { useBots } from "@/lib/useBots";
import StandaloneComposer from "@/app/chat/StandaloneComposer";
import { useAppStore } from "@/app/useAppStore";
import { useTasksView, type TimelineFilter, type TimeRange } from "./TasksViewContext";
import {
  CheckCircle2,
  ChevronDown,
  Clock,
  Loader2,
  RefreshCw,
  Zap,
} from "lucide-react";

// ── Persistent split ratio ──

const SPLIT_KEY = "relay-split-ratio";
const DEFAULT_RATIO = 0.65; // 65% bots, 35% tasks

function loadSplitRatio(): number {
  try {
    const v = localStorage.getItem(SPLIT_KEY);
    if (v) {
      const n = parseFloat(v);
      if (Number.isFinite(n) && n >= 0.2 && n <= 0.8) return n;
    }
  } catch { /* Storage may be unavailable; retain the default/in-memory ratio. */ }
  return DEFAULT_RATIO;
}

function saveSplitRatio(r: number) {
  try { localStorage.setItem(SPLIT_KEY, r.toFixed(4)); } catch { /* Storage may be unavailable; retain the default/in-memory ratio. */ }
}

// ── Drag handle ──

function SplitHandle({
  containerRef,
  ratio,
  onRatioChange,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  ratio: number;
  onRatioChange: (r: number) => void;
}) {
  const dragging = useRef(false);
  const startX = useRef(0);
  const startRatio = useRef(ratio);

  const onPointerDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    if (!containerRef.current) return;
    dragging.current = true;
    startX.current = e.clientX;
    startRatio.current = ratio;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }, [containerRef, ratio]);

  const onPointerMove = useCallback((e: React.PointerEvent) => {
    if (!dragging.current) return;
    const container = containerRef.current;
    if (!container) return;
    const w = container.getBoundingClientRect().width;
    if (w < 1) return;
    const dx = e.clientX - startX.current;
    const next = Math.max(0.25, Math.min(0.8, startRatio.current + dx / w));
    const right = +(1 - next).toFixed(4);
    container.style.gridTemplateColumns = `minmax(0,${next.toFixed(4)}fr) auto minmax(0,${right}fr)`;
  }, [containerRef]);

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    if (!dragging.current) return;
    dragging.current = false;
    const container = containerRef.current;
    if (!container) return;
    const w = container.getBoundingClientRect().width;
    if (w < 1) return;
    const dx = e.clientX - startX.current;
    const final = Math.max(0.25, Math.min(0.8, startRatio.current + dx / w));
    onRatioChange(final);
  }, [containerRef, onRatioChange]);

  return (
    <div
      className="hidden sm:flex sm:order-2 items-center justify-center w-2 cursor-col-resize select-none group/handle shrink-0 -mx-0.5 z-10"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => onRatioChange(DEFAULT_RATIO)}
      title="Drag to resize • double-click to reset"
    >
      <div className="h-10 w-[3px] rounded-full bg-white/[0.06] transition-colors group-hover/handle:bg-white/20 group-active/handle:bg-white/35" />
    </div>
  );
}

const INITIAL_ACTION_LIMIT = 6;

// Docked composer height is measured live with a ResizeObserver (see
// RelayPage.dockedComposerHeight) — hardcoding was leaving a visible dark
// strip between the grid and the composer whenever the guess overshot the
// composer's actual rendered height.

// ── Timeline / time-range filters (types live in TasksViewContext) ──

function matchesTimelineFilter(entry: TEntry, filter: TimelineFilter): boolean {
  switch (filter) {
    case "working":
      return entry.isStreaming;
    case "complete":
      return !entry.isStreaming && (entry.turnStatus === "ok" || entry.turnStatus === "complete");
    default:
      return true;
  }
}

const RANGE_MS: Record<Exclude<TimeRange, "all" | "older">, number> = {
  "1h": 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
};

function matchesTimeRange(entry: TEntry, range: TimeRange, now: number): boolean {
  if (range === "all") return true;
  if (range === "older") return now - entry.timestamp > RANGE_MS["24h"];
  return now - entry.timestamp <= RANGE_MS[range];
}

// ── Main page ──

export default function RelayPage() {
  const { hash } = useLocation();
  const data = useTimelineData();
  const colorMap = useBotColors();
  const [initialNow] = useState(() => Date.now());
  const now = data.updatedAt || initialNow;
  /** Bot slug of the card whose inline composer is currently open. Click a
   *  card → sets it. Click the same card / Escape / click outside → clears it.
   *  Only one card at a time carries the composer. */
  const [activeReplyBotSlug, setActiveReplyBotSlug] = useState<string | null>(null);
  const [composerFocused, setComposerFocused] = useState(false);
  const toggleReply = useCallback((slug: string | null) => {
    setComposerFocused(false);
    setActiveReplyBotSlug((cur) => (cur === slug ? null : slug));
  }, []);
  // Dismiss on Escape.
  useEffect(() => {
    if (!activeReplyBotSlug) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setActiveReplyBotSlug(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeReplyBotSlug]);

  /** Live-measured height of the docked composer (0 when no card is
   *  active → composer isn't mounted → wall gets full viewport). Feeding
   *  the exact value into the wall's height calc means the wall bottom
   *  meets the composer top pixel-for-pixel with no dark strip between. */
  const [dockedComposerHeight, setDockedComposerHeight] = useState(0);

  const dockedComposerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!activeReplyBotSlug) return;
    const el = dockedComposerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setDockedComposerHeight(entry.contentRect.height);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeReplyBotSlug]);

  /** Live visualViewport height + offsetTop — both threshold-free. Pattern
   *  lifted from AppMainNav's bot-rail cap: bind directly to
   *  visualViewport.height. It shrinks on its own when the iOS keyboard
   *  opens and grows back when it closes, with NO "is the keyboard open?"
   *  detection. Every previous attempt in this codebase gated on
   *  `innerHeight - vv.height > 100`, which never trips on the target iOS
   *  devices — the rail regressed for months over that.
   *
   *  offsetTop matters because iOS Safari scrolls the layout viewport UP
   *  when the keyboard opens (visualViewport.offsetTop > 0), which pushes
   *  `position: fixed; top: 0` elements ABOVE the visible viewport. We use
   *  offsetTop to pin the isolate-mode wall back down to the visible top.
   *  Same fix AppMainNav uses for its right-panel top. */
  const [visualHeight, setVisualHeight] = useState<number | null>(() => window.visualViewport?.height ?? null);
  const [visualOffsetTop, setVisualOffsetTop] = useState<number>(() => Math.max(0, Math.round(window.visualViewport?.offsetTop ?? 0)));
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      setVisualHeight(vv.height);
      setVisualOffsetTop(Math.max(0, Math.round(vv.offsetTop)));
    };
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);

  /** Focus signal for the isolate-active-card behavior. A focusin/focusout
   *  event pair on the docked composer subtree is threshold-free and fires
   *  synchronously — perfect for the "user is about to type, hide siblings"
   *  trigger. Do NOT gate isolate on `innerHeight - visualHeight` threshold;
   *  see the visualHeight comment above for why that pattern is banned here. */
  useEffect(() => {
    if (!activeReplyBotSlug) return;
    const el = dockedComposerRef.current;
    if (!el) return;
    const onFocusIn = () => setComposerFocused(true);
    const onFocusOut = (e: FocusEvent) => {
      // Only clear when focus leaves the composer subtree entirely
      // (e.g. tapping the send button shouldn't drop us out of isolate).
      if (!el.contains(e.relatedTarget as Node | null)) {
        setComposerFocused(false);
      }
    };
    el.addEventListener("focusin", onFocusIn);
    el.addEventListener("focusout", onFocusOut);
    return () => {
      el.removeEventListener("focusin", onFocusIn);
      el.removeEventListener("focusout", onFocusOut);
    };
  }, [activeReplyBotSlug]);
  const [actionLimit, setActionLimit] = useState(INITIAL_ACTION_LIMIT);

  // ── View state (shared with TasksToolbar) ──
  const {
    mode: pageMode,
    gridDims,
    sort,
    timelineFilter,
    timeRange,
  } = useTasksView();

  // ── Split pane state ──
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const [splitRatio, setSplitRatio] = useState(loadSplitRatio);
  const handleSplitChange = useCallback((r: number) => {
    setSplitRatio(r);
    saveSplitRatio(r);
  }, []);

  // Only apply 3-column grid on sm+ (≥640px). On mobile the handle is hidden
  // and we want a simple stacked layout — a 3-column grid with a display:none
  // middle child would leave an empty column.
  const [isWide, setIsWide] = useState(() => window.matchMedia("(min-width: 640px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 640px)");
    const handler = (e: MediaQueryListEvent) => setIsWide(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  const splitGridStyle = useMemo(() => {
    if (!isWide) return undefined; // single-column on mobile
    const right = +(1 - splitRatio).toFixed(4);
    return {
      gridTemplateColumns: `minmax(0,${splitRatio.toFixed(4)}fr) auto minmax(0,${right}fr)`,
    } as React.CSSProperties;
  }, [splitRatio, isWide]);

  // Query's dataUpdatedAt refreshes ages with SSE-driven data, not a timer.

  // One card per bot: its newest turn. Order is the chosen sort, applied after
  // the filters (TASK-1539).
  const latestPerBot = useMemo(() => {
    const byBot = new Map<string, TEntry>();
    for (const entry of data.entries) {
      if (entry.kind !== "turn") continue;
      const current = byBot.get(entry.botId);
      if (!current || entry.timestamp > current.timestamp) byBot.set(entry.botId, entry);
    }
    return Array.from(byBot.values());
  }, [data.entries]);

  // The bot bar's order: the saved order over the bot list, as the bar draws
  // it, so it follows a drag on the bar live.
  const { bots } = useBots();
  const savedBotOrder = useBotOrder();
  const botBarOrder = useMemo(() => sortBySavedOrder(bots, savedBotOrder).map((b) => b.slug), [bots, savedBotOrder]);

  const actionEntries = useMemo(() => data.entries.filter((e) => e.kind !== "turn"), [data.entries]);

  const urgentActions = useMemo(
    () => actionEntries.filter((e) => e.kind === "question" || e.kind === "review" || e.kind === "blocked" || e.kind === "failed"),
    [actionEntries],
  );
  const queuedActions = useMemo(() => actionEntries.filter((e) => e.kind === "queued"), [actionEntries]);
  const idleEntries = useMemo(() => actionEntries.filter((e) => e.kind === "idle"), [actionEntries]);

  const filteredBots = useMemo(
    () => sortRelayEntries(
      latestPerBot.filter((e) => matchesTimelineFilter(e, timelineFilter) && matchesTimeRange(e, timeRange, now)),
      sort,
      botBarOrder,
    ),
    [latestPerBot, timelineFilter, timeRange, now, sort, botBarOrder],
  );

  // Orphaned IN_PROGRESS tasks (no bot) — one card per task, sorted newest
  // first, pinned to the bottom of the left column in split mode. Grid mode
  // shows bot cards only.
  const unassignedEntries = useMemo(
    () =>
      data.entries
        .filter((e) => e.kind === "unassigned")
        .sort((a, b) => b.timestamp - a.timestamp || a.id.localeCompare(b.id)),
    [data.entries],
  );

  const handleAdvance = useCallback(() => { data.refetch(); }, [data]);

  const isGrid = pageMode === "grid";

  return (
    <div className={isGrid ? "min-w-0" : "mx-auto min-w-0 max-w-[1600px] space-y-5 pb-6"}>
      {/* Slim status strip in split mode — mode/filter controls live in TasksToolbar */}
      {!isGrid && (
        <div className="flex items-center gap-2 flex-wrap">
          {urgentActions.length > 0 && (
            <div className="flex items-center gap-1.5">
              <Zap className="h-3 w-3 text-amber-400/70" />
              <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-caption font-bold tabular-nums text-amber-200">
                {urgentActions.length} need attention
              </span>
            </div>
          )}
          <div className="flex-1" />
          <span className="font-mono text-caption tabular-nums text-white/25">
            {filteredBots.length} bot{filteredBots.length !== 1 ? "s" : ""}
          </span>
          <button
            onClick={data.refetch}
            className="flex items-center gap-1 rounded-lg border border-white/8 bg-white/[0.02] px-2 py-1 font-mono text-caption text-white/40 transition-colors hover:border-white/20 hover:text-white/70"
            title="Refresh"
          >
            <RefreshCw className={`h-2.5 w-2.5 ${data.isFetching ? "animate-spin" : ""}`} />
            <span className="tabular-nums">{data.updatedAt ? ageLabel(data.updatedAt, now) : "—"}</span>
          </button>
        </div>
      )}

      {/* ── Grid mode: fullscreen viewport-filling card wall ── */}
      {isGrid ? (
        <RelayGridView
          entries={filteredBots}
          gridDims={gridDims}
          isWide={isWide}
          colorMap={colorMap}
          now={now}
          userId={data.userId}
          onAdvance={handleAdvance}
          activeReplyBotSlug={activeReplyBotSlug}
          onToggleReply={toggleReply}
          isLoading={data.isLoading}
          timelineFilter={timelineFilter}
          timeRange={timeRange}
          reserveBottomPx={activeReplyBotSlug ? dockedComposerHeight : 0}
          visualHeight={visualHeight}
          visualOffsetTop={visualOffsetTop}
          composerFocused={!!activeReplyBotSlug && composerFocused}
        />
      ) : (
      <div
        ref={splitContainerRef}
        className="grid gap-6 sm:gap-0"
        style={splitGridStyle}
      >

        {/* ── LEFT: Bot status cards (one per bot, latest activity) ── */}
        <div
          id="bubbles"
          className={`min-w-0 sm:order-1 sm:pr-2 ${hash === "#bubbles" ? "order-1" : "order-2"}`}
        >
          {data.isLoading ? (
            <div className="grid min-h-[200px] place-items-center">
              <div className="flex items-center gap-2 text-white/40">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span className="font-mono text-caption">loading…</span>
              </div>
            </div>
          ) : filteredBots.length === 0 && unassignedEntries.length === 0 ? (
            <div className="grid min-h-[120px] place-items-center rounded-xl border border-white/8 bg-white/[0.01]">
              <p className="font-mono text-caption text-white/35">
                {timelineFilter === "working"
                  ? "No bots working."
                  : timeRange !== "all"
                    ? `No activity${timeRange === "older" ? " older than 24h" : ` in the last ${timeRange}`}.`
                    : "No recent activity."}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {filteredBots.map((entry) => (
                <TimelineEntry
                  key={entry.id}
                  entry={entry}
                  colorMap={colorMap}
                  now={now}
                  userId={data.userId}
                  onAdvance={handleAdvance}
                  isReplying={!!entry.botSlug && activeReplyBotSlug === entry.botSlug}
                  onToggleReply={toggleReply}
                />
              ))}
              {unassignedEntries.map((entry) => (
                <TimelineEntry
                  key={entry.id}
                  entry={entry}
                  colorMap={colorMap}
                  now={now}
                  userId={data.userId}
                  onAdvance={handleAdvance}
                />
              ))}
            </div>
          )}
        </div>

        {/* ── Drag handle ── */}
        <SplitHandle
          containerRef={splitContainerRef}
          ratio={splitRatio}
          onRatioChange={handleSplitChange}
        />

        {/* ── RIGHT: Action cards ── */}
        <div className={`min-w-0 sm:order-3 sm:pl-2 ${hash === "#bubbles" ? "order-2" : "order-1"}`}>
          <div className="sm:sticky sm:top-2 space-y-4">
            {(() => {
              // Merge all action entries, cap at actionLimit
              const allActions = [...urgentActions, ...queuedActions, ...idleEntries];
              const visible = allActions.slice(0, actionLimit);
              const hiddenCount = allActions.length - visible.length;

              // Track where section boundaries fall within the visible slice
              let idx = 0;
              const urgentVisible = visible.slice(idx, idx + urgentActions.length);
              idx += urgentVisible.length;
              const queuedVisible = visible.slice(idx, idx + queuedActions.length);
              idx += queuedVisible.length;
              const idleVisible = visible.slice(idx);

              return (
                <>
                  {/* Urgent: questions, reviews, failed */}
                  {urgentVisible.map((entry) => (
                    <TimelineEntry
                      key={entry.id}
                      entry={entry}
                      colorMap={colorMap}
                      now={now}
                      userId={data.userId}
                      onAdvance={handleAdvance}
                    />
                  ))}

                  {/* Queued */}
                  {queuedVisible.length > 0 && (
                    <>
                      {/* Only show section header when there are urgent items above */}
                      {urgentVisible.length > 0 && (
                        <div className="flex items-center gap-2 pt-1">
                          <Clock className="h-3 w-3 text-sky-400/40" />
                          <span className="text-caption font-medium text-white/30 uppercase tracking-wider">Queued</span>
                          <span className="text-caption tabular-nums text-white/20">{queuedActions.length}</span>
                        </div>
                      )}
                      {queuedVisible.map((entry) => (
                        <TimelineEntry
                          key={entry.id}
                          entry={entry}
                          colorMap={colorMap}
                          now={now}
                          userId={data.userId}
                          onAdvance={handleAdvance}
                        />
                      ))}
                    </>
                  )}

                  {/* Idle */}
                  {idleVisible.length > 0 && (
                    <>
                      {/* Only show section header when there are items above */}
                      {(urgentVisible.length > 0 || queuedVisible.length > 0) && (
                        <div className="flex items-center gap-2 pt-1">
                          <span className="h-1.5 w-1.5 rounded-full bg-slate-500/50" />
                          <span className="text-caption font-medium text-white/30 uppercase tracking-wider">Idle</span>
                          <span className="text-caption tabular-nums text-white/20">{idleEntries.length}</span>
                        </div>
                      )}
                      {idleVisible.map((entry) => (
                        <TimelineEntry
                          key={entry.id}
                          entry={entry}
                          colorMap={colorMap}
                          now={now}
                          userId={data.userId}
                          onAdvance={handleAdvance}
                        />
                      ))}
                    </>
                  )}

                  {/* Show more */}
                  {hiddenCount > 0 && (
                    <button
                      onClick={() => setActionLimit((l) => l + INITIAL_ACTION_LIMIT)}
                      className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.06] bg-white/[0.02] py-2 text-caption font-medium text-white/40 transition-all hover:border-white/15 hover:text-white/70 hover:bg-white/[0.04]"
                    >
                      <ChevronDown className="h-3 w-3" />
                      Show {hiddenCount} more
                    </button>
                  )}

                  {/* All clear */}
                  {allActions.length === 0 && !data.isLoading && (
                    <div className="grid min-h-[100px] place-items-center rounded-xl border border-white/8 bg-white/[0.01]">
                      <div className="flex flex-col items-center gap-1.5">
                        <CheckCircle2 className="h-6 w-6 text-emerald-400/40" strokeWidth={1.5} />
                        <p className="font-mono text-caption text-white/35">All clear</p>
                      </div>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </div>
      </div>
      )}

      {/* List mode: keep the last rows scrollable above the fixed composer
          (grid mode reserves it through reserveBottomPx). */}
      {!isGrid && activeReplyBotSlug && (
        <div aria-hidden="true" style={{ height: dockedComposerHeight }} />
      )}

      {/* Docked composer — one persistent input at the page bottom, IDENTICAL
          to /chat's composer (no bot chip, no close button, no extra chrome).
          Targets whichever card is selected. Click a card / press Escape to
          clear. Only mounts when a bot is selected; no bot selected → no
          composer chrome anywhere on the page. */}
      {activeReplyBotSlug && (
        <DockedComposer botSlug={activeReplyBotSlug} innerRef={dockedComposerRef} />
      )}
    </div>
  );
}

// ── Docked composer ──

/**
 * Sticky composer bar pinned to the bottom of the viewport. Reuses the
 * shared main-chat composer (StandaloneComposer) so send/steer behavior is
 * IDENTICAL to /chat, and renders it with NO extra wrapping chrome (no bot
 * chip, no close button) so the visual matches the /chat composer exactly.
 * Which bot is targeted is shown by the ring highlight on the active card;
 * Escape or re-clicking the card clears the selection.
 */
function DockedComposer({
  botSlug,
  innerRef,
}: {
  botSlug: string;
  /** Ref on the outer wrapper so RelayPage can ResizeObserver its real
   *  rendered height and reserve exactly that many pixels above the wall
   *  — no hardcoded guess, no dark strip between wall and composer. */
  innerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const selectedUser = useAppStore((s) => s.selectedUser);

  return (
    // Full-width docked bar pinned to the bottom of the tasks route pane.
    // No outer bg/border chrome — the composer's own composer-glass-panel
    // IS the visual. `fullWidth` on Composer drops its own max-w-3xl cap
    // and rail-mirror padding so the pill stretches edge-to-edge in this
    // fixed wrapper. Right edge stops at the right-rail; left edge follows
    // the pinned-chat split via --workspace-route-pane-left.
    //
    // NO env(safe-area-inset-bottom) padding here. On iPhone (home-indicator
    // devices), `position: fixed bottom-0` follows the VISUAL viewport up
    // when the keyboard opens. If we also add ~34px of safe-area padding
    // below, the composer sits 34px above where the keyboard actually
    // starts — that dark strip is exactly what shows up under the composer
    // when its input is focused. /chat's composer doesn't apply this
    // padding either; the composer glass pill sitting over the home-
    // indicator zone renders fine (translucent + iOS auto-inverts the
    // indicator color).
    <div
      ref={innerRef}
      className="fixed bottom-0 z-40"
      style={{
        left: "var(--workspace-route-pane-left, 0px)",
        right: "var(--app-right-panel-width, 0px)",
      }}
      role="region"
      aria-label="Send to selected bot"
    >
      <StandaloneComposer
        selectedBot={botSlug}
        selectedUser={selectedUser}
        showStreamingVoiceButton={false}
        fullWidth
      />
    </div>
  );
}

// ── Grid view ──

/** Matches the wall's `gap-3`. */
const GRID_GAP_PX = 12;

function RelayGridView({
  entries,
  gridDims,
  isWide,
  colorMap,
  now,
  userId,
  onAdvance,
  activeReplyBotSlug,
  onToggleReply,
  isLoading,
  timelineFilter,
  timeRange,
  reserveBottomPx,
  visualHeight,
  visualOffsetTop,
  composerFocused,
}: {
  /** Filtered and sorted; the grid shows the first `capacity`. */
  entries: TEntry[];
  gridDims: RelayGridDims;
  isWide: boolean;
  colorMap: ReturnType<typeof useBotColors>;
  now: number;
  userId: string;
  onAdvance: () => void;
  activeReplyBotSlug: string | null;
  onToggleReply: (slug: string | null) => void;
  isLoading: boolean;
  timelineFilter: TimelineFilter;
  timeRange: TimeRange;
  /** Reserve px at bottom for the docked composer so cards don't paint under it. */
  reserveBottomPx: number;
  /** Current visualViewport.height (null when API unsupported). Bound directly
   *  to the wall's height calc so it shrinks with the on-screen keyboard on
   *  iOS, where `100dvh` won't. Threshold-free — see RelayPage's visualHeight
   *  comment for why no `innerHeight - visualHeight > 100` check. */
  visualHeight: number | null;
  /** Current visualViewport.offsetTop. Non-zero when iOS Safari scrolls the
   *  layout viewport up for the keyboard — used to pin the isolate-mode
   *  fixed wall back down to the visible top so it doesn't paint offscreen. */
  visualOffsetTop: number;
  /** True when focus is inside the docked composer subtree. On mobile this
   *  triggers isolate-to-active-card so the card you tapped fills the wall
   *  (and its siblings don't hide behind the keyboard). */
  composerFocused: boolean;
}) {
  // The box's width decides how many of the chosen columns fit readably.
  // A state ref, because the loading, empty and card walls are different
  // elements and the observer must follow whichever is mounted.
  const [gridEl, gridRef] = useState<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!gridEl) return;
    const ro = new ResizeObserver(([entry]) => setBox({ w: entry.contentRect.width, h: entry.contentRect.height }));
    ro.observe(gridEl);
    return () => ro.disconnect();
  }, [gridEl]);

  // Explicit Columns × Rows (TASK-1539): capacity is cols × rows, and fewer
  // eligible bots leave cells empty. A phone shows two stacked cards; a box
  // too narrow for the columns reflows the same slots into more rows.
  const { cols, rows, capacity, rowMinPx } = relayGridLayout(gridDims, { isWide, width: box.w, height: box.h, gap: GRID_GAP_PX });
  const reflowed = isWide && cols < gridDims.cols;

  // Isolate the active card on mobile when the composer has focus. Focus is
  // the reliable trigger — a threshold on `innerHeight - visualHeight`
  // doesn't fire on real iOS devices (the bot rail spent months regressing
  // over exactly that bug; see AppMainNav.tsx comments). Focus arrives
  // synchronously the moment the user taps the textarea, which is the
  // moment they want to see the card they're typing to.
  const isolateActive = !isWide && composerFocused && !!activeReplyBotSlug;

  const baseVisibleBots = entries.slice(0, capacity);
  const visibleBots = isolateActive
    ? entries.filter((e) => e.botSlug === activeReplyBotSlug).slice(0, 1)
    : baseVisibleBots;
  // Visual metadata only: grouping never changes the card order or grid shape.
  // Group before the display cap: resizing or changing the grid must not recolor
  // the same card merely because a newer peer moved outside the visible slice.
  const timeGroups = useMemo(() => groupRelayTimes(entries), [entries]);

  // Isolate mode collapses to a single cell so the one visible card fills
  // the whole wall (no phantom empty grid slots below it).
  const effectiveCols = isolateActive ? 1 : cols;
  const effectiveRows = isolateActive ? 1 : rows;

  // Wall height — bound DIRECTLY to visualViewport.height when available.
  // Threshold-free: visualViewport.height shrinks on its own when the iOS
  // keyboard opens and grows back when it closes, so the wall always fits
  // the visible area. Falls back to 100dvh only when visualViewport isn't
  // supported (very old browsers).
  //
  // In isolate mode we also flip the wall to position:fixed and paint from
  // top:0, which lets the isolated card cover the primary + secondary nav
  // (both `fixed top-0 z-[95]`) so the one card the user cares about gets
  // the full visible viewport. Height stops at the composer's top so the
  // composer stays visible; z-order doesn't matter because they don't
  // overlap. Kicked back to normal (in-flow, nav subtracted) as soon as
  // focus leaves the composer.
  const wallStyle = ((): React.CSSProperties => {
    const baseHeight = visualHeight != null ? `${visualHeight}px` : "100dvh";
    if (isolateActive) {
      return {
        position: "fixed",
        // Ride the visualViewport down — iOS Safari scrolls the layout
        // viewport up when the keyboard opens, which would otherwise
        // put `top: 0` above the visible area. offsetTop puts us back
        // at the visible top.
        top: visualOffsetTop,
        left: 0,
        right: 0,
        height: `calc(${baseHeight} - ${reserveBottomPx}px)`,
        gridTemplateColumns: `repeat(${effectiveCols}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${effectiveRows}, minmax(0, 1fr))`,
        zIndex: 100,
      } as React.CSSProperties;
    }
    return {
      height:
        // The relay's options sit in the section bar (TASK-1514), so only the
        // app nav and that bar are above the wall.
        `calc(${baseHeight} - var(--app-nav-height, 56px) - var(--app-secondary-nav-height, 0px) - var(--ops-strip-offset, 0px) - var(--event-row-offset, 0px) - ${reserveBottomPx}px)`,
      gridTemplateColumns: `repeat(${effectiveCols}, minmax(0, 1fr))`,
      // A reflowed wall keeps the chosen row height and scrolls.
      gridTemplateRows: `repeat(${effectiveRows}, minmax(${rowMinPx}px, 1fr))`,
    } as React.CSSProperties;
  })();

  if (isLoading) {
    return (
      <div ref={gridRef} className="grid place-items-center" style={wallStyle}>
        <div className="flex items-center gap-2 text-white/40">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span className="font-mono text-caption">loading…</span>
        </div>
      </div>
    );
  }

  if (visibleBots.length === 0) {
    return (
      <div ref={gridRef} className="grid place-items-center" style={wallStyle}>
        <div className="rounded-xl border border-white/8 bg-white/[0.01] px-6 py-4">
          <p className="font-mono text-caption text-white/35">
            {timelineFilter === "working"
              ? "No bots working."
              : timeRange !== "all"
                ? `No activity${timeRange === "older" ? " older than 24h" : ` in the last ${timeRange}`}.`
                : "No recent activity."}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={gridRef}
      className="grid gap-3 overflow-y-auto p-3"
      style={wallStyle}
      data-relay-grid={`${gridDims.cols}x${gridDims.rows}`}
      data-relay-reflowed={reflowed || undefined}
    >
      {visibleBots.map((entry) => (
        <div key={entry.id} className="min-h-0 min-w-0">
          <TimelineEntry
            entry={entry}
            timeGroup={isolateActive ? undefined : timeGroups.get(entry.id)}
            colorMap={colorMap}
            now={now}
            userId={userId}
            onAdvance={onAdvance}
            isReplying={!!entry.botSlug && activeReplyBotSlug === entry.botSlug}
            onToggleReply={onToggleReply}
            fillContainer
          />
        </div>
      ))}
    </div>
  );
}

