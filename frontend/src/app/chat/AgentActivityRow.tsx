"use client";
import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  ChevronDown,
  ChevronRight,
  Wrench,
  Maximize2,
  Minimize2,
  Check,
  Copy,
  Menu,
  Rows2,
} from "lucide-react";
import { type ToolActivityCall } from "./activity/agentActivity";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { GroupedToolCards } from "./GroupedToolCards";
import { ChildToolCallsContext } from "./toolMeta";
import { autoDensityForFamily } from "./toolCardDensity";
import { useToolCardAutoDensity, useToolCardDensitySetting } from "./useToolCardDensity";
import { toolReaderKey } from "./toolIdentity";
import { useAnchorMode } from "./AnchorContext";
import {
  formatDuration,
  stableCallIdentity,
  formatToolGroupForClipboard,
} from "./toolCallFormat";
import { copyToClipboard } from "@/lib/clipboard";
/* ─── AgentActivityRow ─────────────────────────────────── */

interface AgentActivityRowProps {
  messageId: string;
  calls: ToolActivityCall[];
  pending?: boolean;
  /** true = fully collapsed (DB history); false = show tool list (active stream) */
  defaultCollapsed?: boolean;
  /** Outer margin classes. Default: full width in a narrow chat, indented past the avatar column in a wide one. */
  wrapperClassName?: string;
}

// `normalizeRawToolCalls` + `RawToolCallItem` moved to ./normalizeRawToolCalls
// so this module exports ONLY its React component — required for Fast Refresh
// (a non-component export here forces a full-page reload on every HMR update).

const AgentActivityRow = React.memo(function AgentActivityRow({
  messageId,
  calls,
  pending,
  defaultCollapsed = true,
  wrapperClassName,
}: AgentActivityRowProps) {
  // Driven by the SAME global tool-card density preference as the interleaved
  // AssistantTurn cards (set from the composer popup). "Full" auto-expands this
  // legacy group's cards; "Med"/"Min" leave them at their per-card defaults so
  // historical transcripts don't mount every body. This row keeps its own
  // segmented density control for per-group overrides.
  // Auto (TASK-2834) uses its per-family states on the interleaved cards; this
  // legacy group has one shared level, so it follows Auto's Default.
  const [densitySetting] = useToolCardDensitySetting();
  const [autoDensity] = useToolCardAutoDensity();
  const toolDensity = densitySetting === "auto"
    ? autoDensityForFamily({ default: autoDensity.default }, "other")
    : densitySetting;
  const autoExpandTools = toolDensity === "expanded";
  // Deep-link landings (`/chat/<bot>?message=<id>`) ignore the live
  // auto-expand preference and start every tool card collapsed. Mass
  // auto-expansion on first paint forces the virtualizer through a wave of
  // measureElement updates as markdown / syntax-highlighted code settle —
  // the visible effect is the anchor row jumping around while the user is
  // trying to read the matched message. Collapsed cards have stable, small
  // heights; the user can still expand individual cards manually.
  //
  // Auto-expand applies to the LIVE turn only (`pending`). Historical
  // groups loaded from the DB always start collapsed — a transcript with
  // hundreds of persisted tool calls would otherwise mount every card body
  // (markdown + syntax highlighting) on first paint and take the page from
  // ~5k to ~50k DOM nodes.
  const anchorMode = useAnchorMode();
  const effectiveAutoExpand = autoExpandTools && !anchorMode;
  const [collapsed, setCollapsed] = useState(
    pending && effectiveAutoExpand ? false : defaultCollapsed,
  );
  // Per-row density override.  null = each card uses its own local state
  // (which respects autoExpandTools).  When set, ALL cards in this group
  // follow:
  //   "minimal"  → header only (single-line view)
  //   "preview"  → header + 160px clipped body (current default)
  //   "expanded" → header + full body
  // Individual cards override this locally; clicking one never changes siblings.
  // Historical turns (mounted non-pending, i.e. loaded from history) start
  // at "minimal" so the transcript reads as a tidy single-line-per-tool
  // summary; the live turn starts at null (per-card verbose defaults) and
  // flips back to minimal when it completes — unless the user touched the
  // density control / a card header, in which case their choice sticks.
  const [groupViewLevel, setGroupViewLevel] = useState<
    "minimal" | "preview" | "expanded" | null
  >(() => (pending ? toolDensity : "minimal"));
  const userTouchedDensityRef = useRef(false);
  const setDensityFromUser = useCallback(
    (level: "minimal" | "preview" | "expanded") => {
      userTouchedDensityRef.current = true;
      setGroupViewLevel((cur) => (cur === level ? null : level));
    },
    [],
  );
  const markCardInteraction = useCallback(() => {
    userTouchedDensityRef.current = true;
  }, []);
  const [copiedGroup, setCopiedGroup] = useState(false);
  const toggle = useCallback(() => setCollapsed((c) => !c), []);

  // Auto-expand when streaming starts (pending transitions to true) and
  // switch density to the live-turn default (verbose / per-card). When the
  // turn completes, drop back to minimal so finished activity reads as a
  // compact summary — but never stomp an explicit user density choice.
  const prevPendingRef = useRef(pending);
  useEffect(() => {
    if (pending && !prevPendingRef.current) {
      setCollapsed(false);
      userTouchedDensityRef.current = false;
      setGroupViewLevel(toolDensity);
    } else if (!pending && prevPendingRef.current && !userTouchedDensityRef.current && !effectiveAutoExpand) {
      setGroupViewLevel("minimal");
    }
    prevPendingRef.current = pending;
  }, [pending, effectiveAutoExpand, toolDensity]);

  // Expand the group whenever the user flips the auto-expand pref on —
  // but only for the live turn. Historical groups stay collapsed (mass
  // expansion of persisted history is exactly the DOM blow-up the
  // collapse-on-load behavior exists to prevent), and anchor mode
  // suppresses auto-expand entirely.
  // Live turn follows the global density pref (minimal / preview / expanded)
  // so the user's choice actually reaches every card — the old code only
  // reacted to the "expanded" case and left minimal/preview stuck at the
  // per-card default (which rendered as the 160px "medium" clamp). An explicit
  // per-row density click (userTouchedDensityRef) still wins.
  useEffect(() => {
    if (!pending || userTouchedDensityRef.current) return;
    const frame = requestAnimationFrame(() => {
      setGroupViewLevel(toolDensity);
      if (effectiveAutoExpand) setCollapsed(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [toolDensity, pending, effectiveAutoExpand]);
  // Track first-seen order across renders. State (not refs) so cross-render
  // updates are tracked properly by React; the rule won't accept ref-based
  // ordering caches. Adjusting the map when `calls` changes is done during
  // render via prev-state tracking, which React explicitly supports.
  const [callOrderState, setCallOrderState] = useState<{ order: Map<string, number>; next: number }>(
    () => ({ order: new Map(), next: 0 }),
  );
  const [prevCallsRef, setPrevCallsRef] = useState(calls);
  if (prevCallsRef !== calls) {
    setPrevCallsRef(calls);
    const activeIds = new Set<string>();
    let workingOrder = callOrderState.order;
    let workingNext = callOrderState.next;
    let changed = false;
    for (const call of calls) {
      const id = stableCallIdentity(call);
      activeIds.add(id);
      if (!workingOrder.has(id)) {
        if (!changed) { workingOrder = new Map(workingOrder); changed = true; }
        workingOrder.set(id, workingNext++);
      }
    }
    for (const id of Array.from(workingOrder.keys())) {
      if (!activeIds.has(id)) {
        if (!changed) { workingOrder = new Map(workingOrder); changed = true; }
        workingOrder.delete(id);
      }
    }
    if (changed) {
      setCallOrderState({ order: workingOrder, next: workingNext });
    }
  }

  const orderedCalls = React.useMemo(() => {
    const map = callOrderState.order;
    return [...calls].sort((a, b) => {
      const aId = stableCallIdentity(a);
      const bId = stableCallIdentity(b);
      const aOrder = map.get(aId) ?? Number.MAX_SAFE_INTEGER;
      const bOrder = map.get(bId) ?? Number.MAX_SAFE_INTEGER;
      if (aOrder !== bOrder) return aOrder - bOrder;
      if (a.iteration !== b.iteration) return a.iteration - b.iteration;
      if (a.index !== b.index) return a.index - b.index;
      return a.key.localeCompare(b.key);
    });
  }, [calls, callOrderState]);

  // TASK-344 (ported from AssistantTurn): pull sub-agent tool calls out of the
  // flat list and nest them under their parent Agent/Workflow card. A call nests
  // when its parentToolUseId matches another card's toolUseId in this group;
  // orphans (parent absent) stay top-level so they never vanish. The map is
  // handed to the nested cards via ChildToolCallsContext.
  const { childrenByParent, topLevelCalls } = React.useMemo(() => {
    const byParent = new Map<string, ToolActivityCall[]>();
    const cardTuids = new Set(
      orderedCalls.map((c) => c.toolUseId).filter(Boolean) as string[],
    );
    const nestable = (c: ToolActivityCall) =>
      !!c.parentToolUseId && cardTuids.has(c.parentToolUseId);
    if (!orderedCalls.some(nestable)) {
      return { childrenByParent: byParent, topLevelCalls: orderedCalls };
    }
    const top: ToolActivityCall[] = [];
    for (const c of orderedCalls) {
      if (nestable(c)) {
        const arr = byParent.get(c.parentToolUseId!) ?? [];
        arr.push(c);
        byParent.set(c.parentToolUseId!, arr);
      } else {
        top.push(c);
      }
    }
    return { childrenByParent: byParent, topLevelCalls: top };
  }, [orderedCalls]);

  const copyToolGroup = useCallback(() => {
    void copyToClipboard(formatToolGroupForClipboard(orderedCalls)).then((ok) => {
      if (!ok) return;
      setCopiedGroup(true);
      setTimeout(() => setCopiedGroup(false), 1200);
    });
  }, [orderedCalls]);

  const handleHeaderKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    toggle();
  }, [toggle]);

  if (!calls.length) return null;

  const toolNames = Array.from(new Set(orderedCalls.map((c) => c.name)));
  const hasPending = pending || orderedCalls.some((c) => c.status === "pending");
  const interruptedCount = orderedCalls.filter((c) => c.status === "interrupted").length;
  const totalDuration = orderedCalls.reduce((sum, c) => sum + (c.durationMs ?? 0), 0);
  const completedCount = orderedCalls.filter((c) => c.status === "completed").length;
  const totalSizeKB = orderedCalls.reduce((sum, c) => {
    const text = typeof c.result === "string" ? c.result : (c.result != null ? JSON.stringify(c.result) : null);
    return sum + ((text?.length ?? 0) / 1024);
  }, 0);

  const totalSizeLabel: [string, string] | null = totalSizeKB > 0
    ? totalSizeKB >= 1024
      ? [`${(totalSizeKB / 1024).toFixed(1)}`, "MB"]
      : totalSizeKB >= 100
        ? [`${Math.round(totalSizeKB)}`, "KB"]
        : totalSizeKB >= 10
          ? [`${totalSizeKB.toFixed(1)}`, "KB"]
          : [`${totalSizeKB.toFixed(2)}`, "KB"]
    : null;

  return (
    <div
      className={`${wrapperClassName ?? "mt-2 mx-1 wide-chat:ml-11"} group/activity tool-activity-row overflow-hidden rounded-xl border border-cyan-400/[0.12] transition-colors duration-200 hover:border-cyan-400/20`}
      style={{
        background:
          "linear-gradient(152deg, rgba(7,14,32,0.7) 0%, rgba(12,22,44,0.5) 56%, rgba(7,14,32,0.7) 100%)",
      }}
    >
      {/* ── Top bar / header ── */}
      <div
        role="button"
        tabIndex={0}
        onClick={toggle}
        onKeyDown={handleHeaderKeyDown}
        className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-white/[0.02]"
        aria-expanded={!collapsed}
        aria-label={`Toggle agent activity for message ${messageId}`}
      >
        {/* Icon */}
        <div className="relative flex h-4 w-4 shrink-0 items-center justify-center">
          <Wrench className="h-3 w-3 text-cyan-400/90" />
          {hasPending && (
            <span className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-amber-400 shadow-[0_0_4px_rgba(251,191,36,0.5)]" />
          )}
        </div>

        {/* Label */}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex items-center gap-1.5 text-caption text-cyan-100/90">
            <span className="font-medium">
              {orderedCalls.length} tool{orderedCalls.length === 1 ? "" : "s"}
            </span>
            <span className="text-white/55">·</span>
            <span className="min-w-0 flex-1 truncate text-white/55">
              {toolNames.join(", ")}
            </span>
          </div>
          {/* Progress bar (collapsed only) */}
          {collapsed && (
            <div className="flex items-center gap-2">
              <div className="h-[2px] flex-1 overflow-hidden rounded-full bg-white/[0.06]">
                <div
                  className="h-full rounded-full transition-[width] duration-500 ease-out"
                  style={{
                    width: `${orderedCalls.length ? (completedCount / orderedCalls.length) * 100 : 0}%`,
                    background: hasPending
                      ? "linear-gradient(90deg, #fbbf24, #f59e0b)"
                      : interruptedCount ? "rgba(148, 163, 184, 0.6)" : "linear-gradient(90deg, #34d399, #10b981)",
                  }}
                />
              </div>
              <span className="text-caption tabular-nums text-white/55">
                {completedCount}/{orderedCalls.length}{interruptedCount ? ` · ${interruptedCount} interrupted` : ""}
              </span>
            </div>
          )}
        </div>

        {/* Right side: size + timing + badge + chevron */}
        <span className="flex shrink-0 items-center gap-1.5">
          {totalSizeLabel && (
            <span className="text-caption tabular-nums text-cyan-400/70">
              {totalSizeLabel[0]} <span className="text-cyan-400/50">{totalSizeLabel[1]}</span>
            </span>
          )}
          {totalDuration > 0 && (
            <span className="hidden text-caption tabular-nums text-white/55 sm:inline">
              {formatDuration(totalDuration)}
            </span>
          )}
          <span
            className={`inline-flex items-center justify-center min-w-[1.2rem] rounded px-1 py-px text-caption font-bold text-white tabular-nums ${
              orderedCalls.length >= 8
                ? "bg-rose-500/25 border border-rose-400/40"
                : orderedCalls.length >= 5
                  ? "bg-amber-500/25 border border-amber-400/40"
                  : orderedCalls.length >= 3
                    ? "bg-cyan-500/25 border border-cyan-400/40"
                    : "bg-emerald-500/20 border border-emerald-400/35"
            }`}
          >
            {orderedCalls.length}
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              copyToolGroup();
            }}
            className="inline-flex items-center justify-center rounded p-0.5 text-white/55 transition-colors hover:bg-white/10 hover:text-white/80"
            title="Copy all tool calls"
            aria-label="Copy all tool calls"
          >
            {copiedGroup ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          </button>
          {collapsed ? (
            <ChevronRight className="h-3 w-3 text-white/55" />
          ) : (
            <ChevronDown className="h-3 w-3 text-white/55" />
          )}
        </span>
      </div>

      {/* ── Expanded content ── */}
      {!collapsed && (
        <div className="border-t border-white/[0.06] px-3 pb-2 pt-2">
          <ChildToolCallsContext.Provider value={childrenByParent}>
          <GroupedToolCards
            items={topLevelCalls}
            getName={(call) => call.name}
            getKey={toolReaderKey}
            className="space-y-2"
            renderCard={(call, followed) => {
              const expandByDefault =
                autoExpandTools ||
                call.name === "Edit" ||
                call.name === "MultiEdit" ||
                call.name === "Write";
              // TASK-1984: one card for every tool (Claude, Codex, MCP).
              return (
                <ClaudeToolCallCard
                  call={call}
                  defaultExpanded={expandByDefault}
                  groupViewLevel={groupViewLevel}
                  followed={followed}
                  onUserOverride={markCardInteraction}
                />
              );
            }}
          />
          </ChildToolCallsContext.Provider>

          {/* ── Bottom controls ── */}
          <div className="mt-1.5 flex items-center justify-end gap-3">
            {/* Density segmented control: minimal / preview / expanded.
                Sets `groupViewLevel` for all cards in this row.  Clicking
                the currently-active level clears the override so cards
                resume their per-card state.  Compact ("minimal") fixes the
                issue where toggling auto-expand off still left the
                160px-clipped preview body visible — minimal hides the body
                entirely (header-only). */}
            <div
              role="group"
              aria-label="Tool call density"
              className="mr-auto inline-flex items-center gap-0.5 rounded border border-white/[0.06] bg-white/[0.02] p-0.5"
            >
              <button
                type="button"
                onClick={() => setDensityFromUser("minimal")}
                className={`flex items-center rounded p-1 transition-colors ${
                  groupViewLevel === "minimal"
                    ? "bg-cyan-500/20 text-cyan-200"
                    : "text-white/45 hover:bg-white/[0.05] hover:text-white/70"
                }`}
                title="Compact — single line per tool"
                aria-pressed={groupViewLevel === "minimal"}
              >
                <Menu className="h-2.5 w-2.5" />
              </button>
              <button
                type="button"
                onClick={() => setDensityFromUser("preview")}
                className={`flex items-center rounded p-1 transition-colors ${
                  groupViewLevel === "preview"
                    ? "bg-cyan-500/20 text-cyan-200"
                    : "text-white/45 hover:bg-white/[0.05] hover:text-white/70"
                }`}
                title="Preview — clipped body"
                aria-pressed={groupViewLevel === "preview"}
              >
                <Rows2 className="h-2.5 w-2.5" />
              </button>
              <button
                type="button"
                onClick={() => setDensityFromUser("expanded")}
                className={`flex items-center rounded p-1 transition-colors ${
                  groupViewLevel === "expanded"
                    ? "bg-cyan-500/20 text-cyan-200"
                    : "text-white/45 hover:bg-white/[0.05] hover:text-white/70"
                }`}
                title="Expand — full body"
                aria-pressed={groupViewLevel === "expanded"}
              >
                <Maximize2 className="h-2.5 w-2.5" />
              </button>
            </div>
            <button
              type="button"
              onClick={copyToolGroup}
              className="flex items-center gap-1 text-caption text-white/55 hover:text-white/70 transition-colors"
              title="Copy all tool calls"
            >
              {copiedGroup ? <Check className="h-2 w-2 text-emerald-400" /> : <Copy className="h-2 w-2" />}
              {copiedGroup ? "copied" : "copy all"}
            </button>
            <button
              type="button"
              onClick={toggle}
              className="flex items-center gap-1 text-caption text-white/55 hover:text-white/65 transition-colors"
            >
              <Minimize2 className="h-2 w-2" />
              collapse
            </button>
          </div>
        </div>
      )}
    </div>
  );
});

export default AgentActivityRow;
