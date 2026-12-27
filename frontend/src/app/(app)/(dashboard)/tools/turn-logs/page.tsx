"use client";

import { useSearchParams } from "@/lib/routing";
import { useNavigate } from "react-router-dom";
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowDownWideNarrow, ArrowUpNarrowWide, RefreshCw } from "lucide-react";
import { useContainerMinWidth } from "@/app/chat/useContainerMinWidth";
import ConfirmDialog from "@/lib/ui/ConfirmDialog";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import DataPanel from "@/app/(app)/(dashboard)/tools/_components/DataPanel";
import ToolsPageShell from "@/app/(app)/(dashboard)/tools/_components/ToolsPageShell";
import { formatFullTimestamp, formatRelativeTime, toEpochMs } from "@/lib/dates";
import { toolsApi, type ContextTrendSnapshot, type TurnLogDetailResponse, type TurnLogListResponse } from "@/app/tools/api";
import { type DateSortDirection } from "@/app/tools/DateSortIndicator";
import { useToolsContext } from "@/app/tools/useToolsContext";
import { useSetSelectedBot } from "@/app/useSetSelectedBot";
import { Badge } from "@/lib/ui";
import { useIsAdmin } from "@/lib/useIsAdmin";
import ContextTrendPanel from "./ContextTrendPanel";
import TurnReader from "./TurnReader";
import TurnStatusBadge from "./TurnStatusBadge";
import { botTurnSearch, trendTurnSearch, turnBelongsToBot } from "./contextTrend";
import { detailFetchGate } from "./detailFetchGate";
import { latestTurnRequest } from "./latestTurnRequest";
import { toolCountLabel, turnListPreview } from "./turnLogMessages";

type TurnListFilterId = "all" | "has-tools" | "errors";

const TURN_LIST_INITIAL_VISIBLE = 25;
const TURN_LIST_LOAD_MORE_STEP = 25;

function parsePositiveInt(value: string | null, fallback: number, min: number, max: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const whole = Math.floor(parsed);
  return Math.min(max, Math.max(min, whole));
}

function matchesSearch(turn: TurnLogListResponse["turns"][number], query: string): boolean {
  if (!query) return true;
  const haystack = [
    turn.id,
    turn.request_id,
    turn.model,
    turn.user_prompt,
    turn.response_preview,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return haystack.includes(query);
}

function nextMatchingIndex<T>(items: T[], startIndex: number, direction: 1 | -1, predicate: (item: T) => boolean): number | null {
  let index = startIndex + direction;
  while (index >= 0 && index < items.length) {
    if (predicate(items[index])) return index;
    index += direction;
  }
  return null;
}

function TurnLogsForBot({ selectedBot, onBotChange }: {
  selectedBot: string; onBotChange: (botId: string) => void;
}) {
  const searchParams = useSearchParams();
  const navigate = useNavigate();
  const activeFilterParam = (searchParams.get("filter") || "all").trim().toLowerCase();
  const listLimit = parsePositiveInt(searchParams.get("limit"), 150, 1, 500);

  const [turnLogs, setTurnLogs] = useState<TurnLogListResponse | null>(null);
  const [selectedTurnId, setSelectedTurnId] = useState<string | null>(null);
  const [turnDetail, setTurnDetail] = useState<TurnLogDetailResponse | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<number | null>(null);
  const normalizedFilterParam: TurnListFilterId =
    activeFilterParam === "has-tools" || activeFilterParam === "errors" ? activeFilterParam : "all";
  const [activeFilter, setActiveFilter] = useState<TurnListFilterId>(normalizedFilterParam);
  const [prevFilterParam, setPrevFilterParam] = useState(normalizedFilterParam);
  const [searchTerm, setSearchTerm] = useState("");
  const [listSortDirection, setListSortDirection] = useState<DateSortDirection>("desc");
  const [visibleTurnCount, setVisibleTurnCount] = useState(TURN_LIST_INITIAL_VISIBLE);
  // Room for the list and the open turn side by side; below it, one or the other.
  const [paneRef, wide] = useContainerMinWidth<HTMLDivElement>(890);
  const deepLinkTurnId = searchParams.get("turn_id")?.trim() || null; // ?turn_id=xxx opens that turn
  const [reading, setReading] = useState(!!deepLinkTurnId);
  const [prevDeepLink, setPrevDeepLink] = useState(deepLinkTurnId);
  if (prevDeepLink !== deepLinkTurnId) {
    setPrevDeepLink(deepLinkTurnId);
    if (deepLinkTurnId) setReading(true);
  }
  const showList = wide || !reading;
  const showReader = wide || reading;
  const isAdmin = useIsAdmin();
  const [wipeTurnId, setWipeTurnId] = useState<string | null>(null);
  const [wiping, setWiping] = useState(false);

  // Sync activeFilter to the URL param during render. Doing this in a
  // useEffect would trigger react-hooks/set-state-in-effect (cascading render);
  // setting state during render is the recommended pattern.
  if (prevFilterParam !== normalizedFilterParam) {
    setPrevFilterParam(normalizedFilterParam);
    setActiveFilter(normalizedFilterParam);
  }

  const detailRequestRef = useRef(0);
  const detailFetchGateRef = useRef(detailFetchGate());
  const loadTurnDetail = useCallback(async (turnId: string) => {
    detailFetchGateRef.current.claim(turnId);
    const requestId = ++detailRequestRef.current;
    setDetailLoading(true);
    setTurnDetail(null);
    setDetailError(null);
    try {
      const detail = await toolsApi.getTurnLogDetail(turnId);
      if (requestId !== detailRequestRef.current) return;
      if (!turnBelongsToBot(detail, selectedBot)) throw new Error("This turn does not belong to the selected bot.");
      setTurnDetail(detail);
    } catch (err) {
      if (requestId !== detailRequestRef.current) return;
      setTurnDetail(null);
      setDetailError(err instanceof Error ? err.message : "Failed to load turn detail");
    } finally {
      if (requestId === detailRequestRef.current) setDetailLoading(false);
    }
  }, [selectedBot]);

  const listRequestFence = useRef(latestTurnRequest());
  const loadTurnLogs = useCallback(async (botId: string, preferredTurnId?: string | null) => {
    const isCurrent = listRequestFence.current.begin();
    setListLoading(true);
    setError(null);
    try {
      const nextTurnLogs = await toolsApi.getTurnLogs(botId, listLimit);
      if (!isCurrent()) return;
      // A deep link is not limited to the newest list page. Fetch and pin its
      // actual turn instead of silently showing an unrelated recent execution.
      if (preferredTurnId && !nextTurnLogs.turns.some((turn) => turn.id === preferredTurnId)) {
        const linked = await toolsApi.getTurnLogDetail(preferredTurnId);
        if (!isCurrent()) return;
        if (!turnBelongsToBot(linked, botId)) throw new Error("This turn does not belong to the selected bot.");
        nextTurnLogs.turns.unshift({ ...linked, tool_call_count: linked.tool_calls?.length ?? 0 });
      }
      if (!isCurrent()) return;
      setTurnLogs(nextTurnLogs);
      setLastRefresh(Date.now());

      if (!nextTurnLogs.turns.length) {
        setSelectedTurnId(null);
        setTurnDetail(null);
        return;
      }

      const preferredStillExists =
        !!preferredTurnId && nextTurnLogs.turns.some((turn) => turn.id === preferredTurnId);
      const nextId = preferredStillExists ? preferredTurnId : nextTurnLogs.turns[0].id;

      if (nextId) {
        setSelectedTurnId(nextId);
        setTurnDetail(null);
        void loadTurnDetail(nextId);
      }
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : "Failed to load turn logs");
    } finally {
      if (isCurrent()) setListLoading(false);
    }
  }, [listLimit, loadTurnDetail]);

  // The chart and navigator share one selection. A first-turn snapshot may
  // be older than the newest list page, so reuse the deep-link path that pins
  // an off-list turn rather than selecting a different recent turn.
  const revealTrendTurn = useRef<string | null>(null);
  const handleTrendTurnSelect = useCallback((row: ContextTrendSnapshot) => {
    listRequestFence.current.cancel();
    detailRequestRef.current += 1;
    revealTrendTurn.current = row.turn_id;
    setDetailLoading(false);
    setTurnDetail(null);
    setSelectedTurnId(null);
    setActiveFilter("all");
    setSearchTerm("");
    setReading(true);
    const search = trendTurnSearch(searchParams, row);
    if (search === searchParams.toString()) {
      void loadTurnLogs(row.bot_id, row.turn_id);
    } else {
      navigate({ pathname: "/ops/turn-logs", search }, { preventScrollReset: true });
    }
  }, [loadTurnLogs, navigate, searchParams]);

  useEffect(() => {
    if (!selectedBot) {
      // queueMicrotask defers the setState calls into a callback so
      // react-hooks/set-state-in-effect doesn't fire.
      queueMicrotask(() => {
        setTurnLogs(null);
        setTurnDetail(null);
        setSelectedTurnId(null);
      });
      return;
    }

    queueMicrotask(() => void loadTurnLogs(selectedBot, deepLinkTurnId));
  }, [selectedBot, loadTurnLogs, deepLinkTurnId]);

  const filteredTurns = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    let nextTurns = turnLogs?.turns || [];

    if (activeFilter === "has-tools") {
      nextTurns = nextTurns.filter((turn) => (turn.tool_call_count || 0) > 0);
    } else if (activeFilter === "errors") {
      nextTurns = nextTurns.filter((turn) => /error|fail/i.test((turn.status || "").toLowerCase()));
    }

    if (query) {
      nextTurns = nextTurns.filter((turn) => matchesSearch(turn, query));
    }

    return [...nextTurns].sort((a, b) => {
      const delta = (toEpochMs(a.created_at) ?? Number.NEGATIVE_INFINITY) - (toEpochMs(b.created_at) ?? Number.NEGATIVE_INFINITY);
      return listSortDirection === "asc" ? delta : -delta;
    });
  }, [turnLogs?.turns, activeFilter, listSortDirection, searchTerm]);

  const visibleTurns = useMemo(() => {
    const visible = filteredTurns.slice(0, visibleTurnCount);
    const linked = deepLinkTurnId && filteredTurns.find((turn) => turn.id === deepLinkTurnId);
    return linked && !visible.some((turn) => turn.id === linked.id) ? [linked, ...visible] : visible;
  }, [filteredTurns, visibleTurnCount, deepLinkTurnId]);
  const canLoadMoreTurns = visibleTurns.length < filteredTurns.length;
  const selectedTurnMeta = useMemo(
    () => filteredTurns.find((turn) => turn.id === selectedTurnId) || null,
    [filteredTurns, selectedTurnId]
  );

  const filterOptions: Array<{ id: TurnListFilterId; label: string; count: number }> = useMemo(
    () => [
      { id: "all", label: "All", count: turnLogs?.turns?.length || 0 },
      {
        id: "has-tools",
        label: "With Tools",
        count: (turnLogs?.turns || []).filter((turn) => (turn.tool_call_count || 0) > 0).length,
      },
      {
        id: "errors",
        label: "Errors",
        count: (turnLogs?.turns || []).filter((turn) => /error|fail/i.test((turn.status || "").toLowerCase())).length,
      },
    ],
    [turnLogs?.turns]
  );

  // Keep selectedTurnId in sync with the visible/filtered list. We diff the
  // filteredTurns reference and apply state changes during render — this
  // avoids react-hooks/set-state-in-effect (cascading renders) for the
  // "selected item no longer exists in the list" reset, while the async
  // detail fetch is kicked off from a separate effect that watches the
  // newly-selected id.
  const [prevFilteredTurnsRef, setPrevFilteredTurnsRef] = useState(filteredTurns);
  if (prevFilteredTurnsRef !== filteredTurns) {
    setPrevFilteredTurnsRef(filteredTurns);
    if (!filteredTurns.length) {
      if (selectedTurnId !== null) setSelectedTurnId(null);
      if (turnDetail !== null) setTurnDetail(null);
    } else {
      const stillVisible = selectedTurnId
        && filteredTurns.some((turn) => turn.id === selectedTurnId);
      const mayAutoSelect = wide ||selectedTurnId !== null;
      if (!stillVisible && mayAutoSelect) {
        setSelectedTurnId(filteredTurns[0].id);
      }
    }
  }

  // After selectedTurnId moves to an id that has no loaded detail yet,
  // fetch the detail. The fetch internally calls setState only after an
  // `await`, so the rule is satisfied (state changes happen in a callback).
  // Explicit loads claim their id in loadTurnDetail, so this only fetches for
  // selection changes that didn't already request the detail.
  useEffect(() => {
    if (!detailFetchGateRef.current.shouldFetchOnSelect(selectedTurnId) || !selectedTurnId) return;
    void loadTurnDetail(selectedTurnId);
  }, [selectedTurnId, loadTurnDetail]);

  // Reset the visible-turn page size whenever the filter / search /
  // dataset changes. Tracking the previous trigger lets us flip state during
  // render instead of via useEffect → setState (which would cascade-render).
  const visibleResetKey = `${activeFilter}|${searchTerm}|${turnLogs?.turns?.length ?? -1}`;
  const [prevVisibleResetKey, setPrevVisibleResetKey] = useState(visibleResetKey);
  if (prevVisibleResetKey !== visibleResetKey) {
    setPrevVisibleResetKey(visibleResetKey);
    setVisibleTurnCount(TURN_LIST_INITIAL_VISIBLE);
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName.toLowerCase();
        if (tag === "input" || tag === "textarea" || target.isContentEditable) {
          return;
        }
        // Arrow keys scroll the open turn while it has focus; j and k still change turns.
        if (event.key.startsWith("Arrow") && target.closest?.("[data-turn-reader-flow]")) return;
      }

      if (!filteredTurns.length) return;

      const currentIndex = filteredTurns.findIndex((turn) => turn.id === selectedTurnId);
      const safeIndex = currentIndex >= 0 ? currentIndex : 0;

      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        const nextIndex = Math.min(filteredTurns.length - 1, safeIndex + 1);
        const nextTurn = filteredTurns[nextIndex];
        if (nextTurn && nextTurn.id !== selectedTurnId) {
          if (nextIndex >= visibleTurnCount) {
            setVisibleTurnCount((prev) => Math.min(filteredTurns.length, Math.max(prev + TURN_LIST_LOAD_MORE_STEP, nextIndex + 1)));
          }
          setSelectedTurnId(nextTurn.id);
          void loadTurnDetail(nextTurn.id);
        }
        return;
      }

      if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        const nextIndex = Math.max(0, safeIndex - 1);
        const nextTurn = filteredTurns[nextIndex];
        if (nextTurn && nextTurn.id !== selectedTurnId) {
          setSelectedTurnId(nextTurn.id);
          void loadTurnDetail(nextTurn.id);
        }
        return;
      }

      if (event.key === "]" || event.key === "[") {
        event.preventDefault();
        const direction = event.key === "]" ? 1 : -1;
        const nextIndex = nextMatchingIndex(
          filteredTurns,
          safeIndex,
          direction,
          (turn) => /error|fail/i.test((turn.status || "").toLowerCase())
        );
        if (nextIndex === null) return;
        const nextTurn = filteredTurns[nextIndex];
        if (nextIndex >= visibleTurnCount) {
          setVisibleTurnCount((prev) => Math.min(filteredTurns.length, Math.max(prev + TURN_LIST_LOAD_MORE_STEP, nextIndex + 1)));
        }
        setSelectedTurnId(nextTurn.id);
        void loadTurnDetail(nextTurn.id);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [filteredTurns, selectedTurnId, loadTurnDetail, visibleTurnCount]);

  // TASK-3469: permanent delete of the turn and its messages; the row leaves the list.
  const confirmWipe = async () => {
    if (!wipeTurnId) return;
    setWiping(true);
    try {
      await toolsApi.wipeTurn(wipeTurnId);
      const wiped = wipeTurnId;
      setTurnLogs((prev) => (prev ? { ...prev, turns: prev.turns.filter((turn) => turn.id !== wiped) } : prev));
      if (selectedTurnId === wiped) {
        detailRequestRef.current += 1;
        setSelectedTurnId(null);
        setTurnDetail(null);
        setReading(false);
      }
      setWipeTurnId(null);
    } catch (err) {
      setWipeTurnId(null);
      setDetailError(err instanceof Error ? err.message : "Failed to wipe turn");
    } finally {
      setWiping(false);
    }
  };

  const turnCardRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [leftCanScroll, setLeftCanScroll] = useState(false);

  // Going back to the list lands on the turn that was open.
  const returnToCard = useRef(false);
  const backToList = () => {
    returnToCard.current = true;
    setReading(false);
  };
  useLayoutEffect(() => {
    if (!showList || !returnToCard.current) return;
    returnToCard.current = false;
    if (selectedTurnId) turnCardRefs.current.get(selectedTurnId)?.focus();
  }, [showList, selectedTurnId]);

  // A chart click opens the turn; beside the reader, its card also scrolls into view.
  useEffect(() => {
    const turnId = revealTrendTurn.current;
    if (!turnId || selectedTurnId !== turnId) return;
    const cardEl = turnCardRefs.current.get(turnId);
    if (!cardEl) {
      if (!showList) revealTrendTurn.current = null;
      return;
    }
    revealTrendTurn.current = null;
    cardEl.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [selectedTurnId, visibleTurns, showList]);

  // Ordinary selection keeps the selected card in view beside the reader.
  useEffect(() => {
    if (!selectedTurnId || !wide || revealTrendTurn.current) return;
    const cardEl = turnCardRefs.current.get(selectedTurnId);
    if (!cardEl) return;
    cardEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [selectedTurnId, wide]);

  // The list scrolls itself beside the reader; alone, the page scrolls.
  const listScrollRef = useRef<HTMLDivElement>(null);
  const listScroller = () => (wide ? listScrollRef.current : document.querySelector(".app-scroll-container"));

  // Track whether the list has more content below
  useEffect(() => {
    const el = wide ? listScrollRef.current : document.querySelector(".app-scroll-container");
    if (!el || !showList) return;
    const check = () => {
      setLeftCanScroll(el.scrollHeight - el.scrollTop - el.clientHeight > 120);
    };
    check();
    el.addEventListener("scroll", check, { passive: true });
    return () => el.removeEventListener("scroll", check);
  }, [visibleTurns.length, wide, showList]);

  useToolsPageControls("/ops/turn-logs", {
    bot: { value: selectedBot, onChange: onBotChange },
    search: { label: "Search turns", value: searchTerm, onChange: (value) => { setSearchTerm(value); setReading(false); } },
    choices: [{
      label: "Turn filter", value: activeFilter, view: true,
      onChange: (value) => { setActiveFilter(value as TurnListFilterId); setReading(false); },
      options: filterOptions.map((f) => ({ value: f.id, label: `${f.label} ${f.count}` })),
    }],
    count: lastRefresh ? `updated ${formatRelativeTime(lastRefresh)}` : "not loaded",
    actions: [
      { label: listSortDirection === "desc" ? "Newest first" : "Oldest first",
        Icon: listSortDirection === "desc" ? ArrowDownWideNarrow : ArrowUpNarrowWide,
        onClick: () => setListSortDirection((prev) => (prev === "desc" ? "asc" : "desc")) },
      { label: "Refresh turns", Icon: RefreshCw, disabled: listLoading || !selectedBot, busy: listLoading,
        onClick: () => void (selectedBot ? loadTurnLogs(selectedBot, selectedTurnId) : Promise.resolve()) },
    ],
  });

  // With a turn open the page fills the viewport and never scrolls; the list and the turn each scroll on their own.
  // Height = viewport minus the top bar, section bar, event row and the tools surface's vertical padding.
  return (
    <ToolsPageShell
      className={showReader
        ? "gap-3 !pb-0 h-[calc(100dvh-var(--app-nav-height,56px)-max(var(--app-secondary-nav-height,0px)+var(--ops-strip-offset,0px),var(--bot-strip-clear,0px))-var(--event-row-offset,0px)-0.75rem-max(1rem,env(safe-area-inset-bottom)))]"
        : "gap-3"}
      contentClassName={showReader ? "min-h-0 flex-1 grid-rows-[minmax(0,1fr)]" : undefined}
      header={<h1 className="sr-only">Turn Logs</h1>}
    >
      <div ref={paneRef} className={showReader ? "flex h-full min-h-0 flex-col gap-3" : "space-y-3"}>
      {showList ? <ContextTrendPanel pageBot={selectedBot || null} onSelectTurn={handleTrendTurnSelect} /> : null}
      {listLoading && !turnLogs ? (
        <DataPanel title="Turn Navigator" description="" loading error={null} />
      ) : error ? (
        <DataPanel title="Turn Navigator" description="" error={error} />
      ) : (
        <div className="relative min-h-0 flex-1">
          <div className={wide ? "grid h-full grid-cols-[clamp(20rem,33%,32rem)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-3.5" : "h-full"}>
            {showList ? <div
              ref={listScrollRef}
              data-testid="turn-list-scroll"
              className={`relative space-y-2 ${wide ? "min-h-0 overflow-y-auto overscroll-contain pr-1" : ""}`}
            >
              {visibleTurns.map((turn) => {
                const active = turn.id === selectedTurnId;
                return (
                    <button
                      key={turn.id}
                      aria-current={active}
                      ref={(el) => {
                        if (el) turnCardRefs.current.set(turn.id, el);
                        else turnCardRefs.current.delete(turn.id);
                      }}
                      type="button"
                      onClick={() => {
                        if (turn.id !== selectedTurnId || !turnDetail) {
                          setSelectedTurnId(turn.id);
                          void loadTurnDetail(turn.id);
                        }
                        setReading(true);
                      }}
                      className={`w-full rounded-2xl border px-3 py-2.5 text-left transition ${
                        active
                          ? "border-cyan-300/25 bg-cyan-400/[0.08]"
                          : "border-white/[0.08] bg-white/[0.025] hover:border-cyan-300/20"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption">
                            <p className="min-w-0 uppercase tracking-[0.16em] text-white/55">
                              {formatFullTimestamp(turn.created_at)}
                            </p>
                            <p className="min-w-0 truncate text-white/62">
                              {turn.model || "unknown model"}
                            </p>
                          </div>
                          <p className="mt-1 line-clamp-2 break-words text-body text-white/85">
                            {turnListPreview(turn.user_prompt, turn.response_preview)}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                          {(turn.tool_call_count || 0) > 0 ? (
                            <Badge tone="neutral">{toolCountLabel(turn.tool_call_count || 0)}</Badge>
                          ) : null}
                          {turn.animation ? <Badge tone="neutral">▶ {turn.animation}</Badge> : null}
                          <TurnStatusBadge status={turn.status} />
                        </div>
                      </div>
                    </button>
                );
              })}

              {!listLoading && !filteredTurns.length ? (
                <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] px-3 py-3 text-body text-white/55">
                  No turns matched this filter.
                </div>
              ) : null}

              {!listLoading && canLoadMoreTurns ? (
                <button
                  type="button"
                  onClick={() => setVisibleTurnCount((prev) => Math.min(filteredTurns.length, prev + TURN_LIST_LOAD_MORE_STEP))}
                  className="w-full rounded-2xl border border-white/12 bg-white/[0.04] px-3 py-2 text-caption text-white/80 transition hover:bg-white/[0.08]"
                >
                  Show {Math.min(TURN_LIST_LOAD_MORE_STEP, filteredTurns.length - visibleTurnCount)} more
                </button>
              ) : null}

              {leftCanScroll ? (
                <button
                  type="button"
                  onClick={() => {
                    const el = listScroller();
                    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                  }}
                  className="sticky bottom-3 left-1/2 -translate-x-1/2 z-10 w-8 h-8 rounded-full bg-slate-800/80 hover:bg-slate-700/80 border border-white/10 flex items-center justify-center text-white/50 hover:text-white transition-all"
                  aria-label="Scroll to bottom of list"
                >
                  <ArrowDown className="w-4 h-4" />
                </button>
              ) : null}
            </div> : null}

            {showReader ? <TurnReader
              turn={selectedTurnMeta}
              detail={turnDetail}
              loading={detailLoading}
              error={detailError}
              onBack={wide ? undefined : backToList}
              onWipe={isAdmin ? setWipeTurnId : undefined}
            /> : null}
          </div>
          <ConfirmDialog
            open={wipeTurnId !== null}
            title="Wipe this turn for good?"
            description={<p>This permanently deletes the turn, its prompt, the bot&apos;s reply and its tool calls from the bot&apos;s history. It can&apos;t be restored, and the bot won&apos;t see it again. Summaries or memories made from it earlier stay.</p>}
            confirmPhrase="wipe"
            confirmLabel="Wipe turn"
            working={wiping}
            onConfirm={() => void confirmWipe()}
            onCancel={() => setWipeTurnId(null)}
          />
        </div>
      )}
      </div>
    </ToolsPageShell>
  );
}

function TurnLogsPageContent() {
  const searchParams = useSearchParams();
  const navigate = useNavigate();
  const { selectedBot: storedBot } = useToolsContext();
  const setSelectedBot = useSetSelectedBot();
  const selectedBot = searchParams.get("bot")?.trim() || storedBot;
  const onBotChange = useCallback((botId: string) => {
    if (botId === selectedBot) return;
    setSelectedBot(botId);
    navigate({ pathname: "/ops/turn-logs", search: botTurnSearch(searchParams, botId) },
      { preventScrollReset: true });
  }, [navigate, searchParams, selectedBot, setSelectedBot]);

  // A turn, its detail and pending fetches belong to one bot. Remounting on
  // bot changes discards every previous selection before the new bot paints.
  return <TurnLogsForBot key={selectedBot || ""} selectedBot={selectedBot} onBotChange={onBotChange} />;
}

export default function ToolsTurnLogsPage() {
  return (
    <Suspense fallback={<div className="p-4 text-body text-white/55">Loading...</div>}>
      <TurnLogsPageContent />
    </Suspense>
  );
}
