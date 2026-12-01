"use client";

import { useSearchParams } from "@/lib/routing";
import { useNavigate } from "react-router-dom";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowDownWideNarrow, ArrowUpNarrowWide, RefreshCw, X } from "lucide-react";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import DataPanel from "@/app/(app)/(dashboard)/tools/_components/DataPanel";
import PageHeader from "@/app/(app)/(dashboard)/tools/_components/PageHeader";
import StatusBadge from "@/app/(app)/(dashboard)/tools/_components/StatusBadge";
import ToolsPageShell from "@/app/(app)/(dashboard)/tools/_components/ToolsPageShell";
import { formatFullTimestamp, formatRelativeTime, toEpochMs } from "@/app/(app)/(dashboard)/tools/_lib/dates";
import { getHealthTone } from "@/app/(app)/(dashboard)/tools/_lib/health";
import { toolsApi, type ContextTrendSnapshot, type TurnLogDetailResponse, type TurnLogListResponse } from "@/app/tools/api";
import { type DateSortDirection } from "@/app/tools/DateSortIndicator";
import { useToolsContext } from "@/app/tools/useToolsContext";
import { useSetSelectedBot } from "@/app/useSetSelectedBot";
import JsonTree from "@/app/tools/JsonTree";
import AgentActivityRow from "@/app/chat/AgentActivityRow";
import { normalizeRawToolCalls } from "@/app/chat/normalizeRawToolCalls";
import ContextTrendPanel from "./ContextTrendPanel";
import TurnRequestMessages from "./TurnRequestMessages";
import TurnEgressRequests from "./TurnEgressRequests";
import { botTurnSearch, trendTurnSearch, turnBelongsToBot } from "./contextTrend";
import { detailFetchGate } from "./detailFetchGate";
import { latestTurnRequest } from "./latestTurnRequest";
import { turnListPreview } from "./turnLogMessages";

type TurnListFilterId = "all" | "has-tools" | "errors";
type DetailTabId = "payload" | "tools" | "turn" | "error";

const TURN_LIST_INITIAL_VISIBLE = 25;
const TURN_LIST_LOAD_MORE_STEP = 25;

function parsePositiveInt(value: string | null, fallback: number, min: number, max: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const whole = Math.floor(parsed);
  return Math.min(max, Math.max(min, whole));
}

function parseJsonLike(value: unknown): { isJson: boolean; parsed: unknown; text: string } {
  if (typeof value === "string") {
    const text = value;
    const trimmed = text.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return { isJson: true, parsed: JSON.parse(trimmed), text };
      } catch {
        return { isJson: false, parsed: value, text };
      }
    }
    return { isJson: false, parsed: value, text };
  }

  if (typeof value === "object" && value !== null) {
    return { isJson: true, parsed: value, text: JSON.stringify(value, null, 2) || "" };
  }

  return { isJson: false, parsed: value, text: String(value ?? "") };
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
  const [detailTab, setDetailTab] = useState<DetailTabId>("payload");
  const [jsonCollapseLevel, setJsonCollapseLevel] = useState<number | boolean>(2);

  // Sync activeFilter to the URL param during render. Doing this in a
  // useEffect would trigger react-hooks/set-state-in-effect (cascading render);
  // setting state during render is the recommended pattern.
  if (prevFilterParam !== normalizedFilterParam) {
    setPrevFilterParam(normalizedFilterParam);
    setActiveFilter(normalizedFilterParam);
  }

  // Detect desktop (lg breakpoint = 1024px) for scroll behaviour. State so
  // we can read it in render without tripping react-hooks/refs.
  const [isDesktop, setIsDesktop] = useState<boolean>(
    () => typeof window !== "undefined" && window.innerWidth >= 1024,
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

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
      setDetailTab(detail.error_text ? "error" : "payload");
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
    const search = trendTurnSearch(searchParams, row);
    if (search === searchParams.toString()) {
      void loadTurnLogs(row.bot_id, row.turn_id);
    } else {
      navigate({ pathname: "/ops/turn-logs", search }, { preventScrollReset: true });
    }
  }, [loadTurnLogs, navigate, searchParams]);

  // Deep-link: ?turn_id=xxx selects a specific turn on load
  const deepLinkTurnId = searchParams.get("turn_id")?.trim() || null;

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
  const detailModel = turnDetail?.model || selectedTurnMeta?.model || "";
  const detailCreatedAtRaw = turnDetail?.created_at || selectedTurnMeta?.created_at || "";
  const detailDescription = selectedTurnMeta
    ? detailModel
      ? `${selectedTurnMeta.id} • ${detailModel}`
      : selectedTurnMeta.id
    : "Select a turn to inspect raw payloads.";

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
      const mayAutoSelect = isDesktop || selectedTurnId !== null;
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

  const responseParsed = useMemo(() => parseJsonLike(turnDetail?.response), [turnDetail?.response]);
  const requestParsed = useMemo(() => parseJsonLike(turnDetail?.request), [turnDetail?.request]);
  const toolsParsed = useMemo(() => parseJsonLike(turnDetail?.tool_calls || []), [turnDetail?.tool_calls]);
  const normalizedToolCalls = useMemo(
    () =>
      turnDetail && Array.isArray(turnDetail.tool_calls)
        ? normalizeRawToolCalls({
            turnId: turnDetail.id,
            messageId: turnDetail.id,
            createdAt: turnDetail.created_at,
            model: turnDetail.model,
            calls: turnDetail.tool_calls,
          })
        : [],
    [turnDetail],
  );

  const detailTabs: Array<{ id: DetailTabId; label: string; visible: boolean }> = [
    { id: "payload", label: "Payload", visible: true },
    { id: "tools", label: `Tools (${turnDetail?.tool_calls?.length || 0})`, visible: true },
    { id: "turn", label: "Turn JSON", visible: true },
    { id: "error", label: "Error", visible: Boolean(turnDetail?.error_text) },
  ];

  const collapseOptions: Array<{ label: string; value: number | boolean }> = [
    { label: "All", value: false },
    { label: "L1", value: 1 },
    { label: "L2", value: 2 },
    { label: "L3", value: 3 },
  ];

  const renderDetailBody = () => {
    if (!turnDetail) return null;

    if (detailTab === "payload") {
      return (
        <div className="space-y-3">
          <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
            <p className="text-caption uppercase tracking-[0.16em] text-white/45">Response</p>
            <div className="mt-2">
              {responseParsed.isJson ? (
                <JsonTree value={responseParsed.parsed} collapsed={jsonCollapseLevel} />
              ) : (
                <pre className="text-caption text-white/80 whitespace-pre-wrap break-words leading-relaxed">{responseParsed.text}</pre>
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
            <p className="text-caption uppercase tracking-[0.16em] text-white/45">Request</p>
            <div className="mt-2">
              {requestParsed.isJson ? (
                <JsonTree value={requestParsed.parsed} collapsed={jsonCollapseLevel} />
              ) : (
                <pre className="text-caption text-white/80 whitespace-pre-wrap break-words leading-relaxed">{requestParsed.text}</pre>
              )}
            </div>
          </div>
        </div>
      );
    }

    if (detailTab === "tools") {
      return (
        <div className="space-y-3">
          {normalizedToolCalls.length > 0 ? (
            <AgentActivityRow
              messageId={turnDetail.id}
              calls={normalizedToolCalls}
              wrapperClassName="m-0"
            />
          ) : null}

          <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
            <p className="text-caption uppercase tracking-[0.16em] text-white/45">Raw Tool JSON</p>
            <div className="mt-2">
              {toolsParsed.isJson ? (
                <JsonTree value={toolsParsed.parsed} collapsed={jsonCollapseLevel} />
              ) : (
                <pre className="text-caption text-white/80 whitespace-pre-wrap break-words leading-relaxed">{toolsParsed.text}</pre>
              )}
            </div>
          </div>
        </div>
      );
    }

    if (detailTab === "turn") {
      return <JsonTree value={turnDetail} collapsed={jsonCollapseLevel} />;
    }

    if (detailTab === "error") {
      return (
        <pre className="text-caption text-red-100 whitespace-pre-wrap break-words leading-relaxed">
          {turnDetail.error_text || "No error payload."}
        </pre>
      );
    }

    return null;
  };

  const turnCardRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [leftCanScroll, setLeftCanScroll] = useState(false);

  // A chart click reveals the selected turn on both layouts. On narrow panes
  // the raw detail sits immediately below that card; wide layouts show it beside the list.
  useEffect(() => {
    const turnId = revealTrendTurn.current;
    if (!turnId || selectedTurnId !== turnId) return;
    const cardEl = turnCardRefs.current.get(turnId);
    if (!cardEl) return;
    revealTrendTurn.current = null;
    cardEl.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [selectedTurnId, visibleTurns]);

  // Ordinary navigator selection preserves the existing desktop scroll behavior.
  useEffect(() => {
    if (!selectedTurnId || !isDesktop || revealTrendTurn.current) return;
    const cardEl = turnCardRefs.current.get(selectedTurnId);
    if (!cardEl) return;
    cardEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [selectedTurnId, isDesktop]);

  // Track whether the outer page has more content below
  useEffect(() => {
    const el = document.querySelector(".app-scroll-container");
    if (!el) return;
    const check = () => {
      setLeftCanScroll(el.scrollHeight - el.scrollTop - el.clientHeight > 120);
    };
    check();
    el.addEventListener("scroll", check, { passive: true });
    return () => el.removeEventListener("scroll", check);
  }, [visibleTurns.length]);



  useToolsPageControls("/ops/turn-logs", {
    bot: { value: selectedBot, onChange: onBotChange },
    search: { label: "Search turns", value: searchTerm, onChange: setSearchTerm },
    choices: [{
      label: "Turn filter", value: activeFilter, view: true,
      onChange: (value) => setActiveFilter(value as TurnListFilterId),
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

  return (
    <ToolsPageShell
      className="gap-3"
      header={
        <PageHeader
          title="Turn Logs"
          description="Raw turn payloads with faster selection, filters, and keyboard navigation."
          className="px-4 py-3"
        />
      }
    >
      <ContextTrendPanel pageBot={selectedBot || null} onSelectTurn={handleTrendTurnSelect} />
      {listLoading && !turnLogs ? (
        <DataPanel title="Turn Navigator" description="" loading error={null} />
      ) : error ? (
        <DataPanel title="Turn Navigator" description="" error={error} />
      ) : (
        <div className="relative min-h-0">
          <div className="grid grid-cols-1 gap-3 xl:grid-cols-[minmax(18rem,30rem)_minmax(22rem,1fr)] 2xl:grid-cols-[minmax(20rem,32rem)_minmax(24rem,1fr)]">
            {/* Left column: turn list (with inline detail on mobile) */}
            <div className="relative space-y-2">
              {visibleTurns.map((turn) => {
                const active = turn.id === selectedTurnId;
                const tone = getHealthTone(turn.status);
                return (
                  <div key={turn.id}>
                    <button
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
                            <p className="shrink-0 uppercase tracking-[0.16em] text-white/40">
                              {formatFullTimestamp(turn.created_at)}
                            </p>
                            <span className="text-white/25">•</span>
                            <p className="min-w-0 truncate text-white/62">
                              {turn.model || "unknown model"}
                            </p>
                          </div>
                          <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-body text-white/85">
                            {turnListPreview(turn.user_prompt, turn.response_preview)}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                          {(turn.tool_call_count || 0) > 0 ? (
                            <StatusBadge tone="neutral">{turn.tool_call_count} tools</StatusBadge>
                          ) : null}
                          {turn.animation ? (
                            <StatusBadge tone="neutral">▶ {turn.animation}</StatusBadge>
                          ) : null}
                          {turn.status ? <StatusBadge tone={tone}>{turn.status}</StatusBadge> : null}
                        </div>
                      </div>
                    </button>

                    {/* Mobile inline detail — shown right after selected card */}
                    {active && selectedTurnId === turn.id ? (
                      <div className="mt-2 xl:hidden">
                        <DataPanel
                          title="Raw Detail"
                          description={detailDescription}
                          loading={detailLoading && !turnDetail}
                          error={detailError}
                          action={
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedTurnId(null);
                                setTurnDetail(null);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 py-1.5 text-caption text-white/70 transition hover:bg-white/[0.08]"
                              aria-label="Close detail"
                            >
                              <X className="h-3 w-3" />
                              Close
                            </button>
                          }
                        >
                          {!detailLoading && !turnDetail && !detailError ? (
                            <p className="text-body text-white/55">Select a turn from the navigator.</p>
                          ) : null}

                          {turnDetail ? (
                            <div className="space-y-3">
                              <div className="grid gap-2 sm:grid-cols-2">
                                <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
                                  <p className="text-caption uppercase tracking-[0.16em] text-white/45">Timestamp</p>
                                  <p className="mt-2 text-body text-white/85">{formatFullTimestamp(detailCreatedAtRaw)}</p>
                                </div>
                                <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
                                  <p className="text-caption uppercase tracking-[0.16em] text-white/45">Raw Timestamp</p>
                                  <p className="mt-2 break-words font-mono text-caption text-white/70">{detailCreatedAtRaw || "-"}</p>
                                </div>
                              </div>

                              <TurnRequestMessages detail={turnDetail} />
                              <TurnEgressRequests detail={turnDetail} />
                              <div className="flex flex-wrap gap-2">
                                {turnDetail.status ? <StatusBadge tone={getHealthTone(turnDetail.status)}>{turnDetail.status}</StatusBadge> : null}
                                {turnDetail.animation ? <StatusBadge tone="neutral">▶ {turnDetail.animation}</StatusBadge> : null}
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                {detailTabs.filter((tab) => tab.visible).map((tab) => (
                                  <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setDetailTab(tab.id)}
                                    className={`rounded-full border px-3 py-1.5 text-caption font-medium transition ${
                                      detailTab === tab.id
                                        ? "border-cyan-300/25 bg-cyan-400/[0.1] text-cyan-100"
                                        : "border-white/12 bg-white/[0.03] text-white/70 hover:bg-white/[0.08]"
                                    }`}
                                  >
                                    {tab.label}
                                  </button>
                                ))}

                                {detailTab !== "error" ? (
                                  <div className="ml-auto flex items-center gap-1">
                                    {collapseOptions.map((option) => (
                                      <button
                                        key={`collapse-${option.label}`}
                                        type="button"
                                        onClick={() => setJsonCollapseLevel(option.value)}
                                        className={`rounded border px-2 py-1 text-caption ${
                                          jsonCollapseLevel === option.value
                                            ? "border-cyan-300/25 bg-cyan-400/[0.1] text-cyan-100"
                                            : "border-white/12 bg-white/[0.03] text-white/70"
                                        }`}
                                      >
                                        {option.label}
                                      </button>
                                    ))}
                                  </div>
                                ) : null}
                              </div>

                              <div className="rounded-2xl border border-white/[0.08] bg-black/20 p-3">
                                {renderDetailBody()}
                              </div>
                            </div>
                          ) : null}
                        </DataPanel>
                      </div>
                    ) : null}
                  </div>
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
                    const el = document.querySelector(".app-scroll-container");
                    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
                  }}
                  className="sticky bottom-3 left-1/2 -translate-x-1/2 z-10 w-8 h-8 rounded-full bg-slate-800/80 hover:bg-slate-700/80 border border-white/10 flex items-center justify-center text-white/50 hover:text-white transition-all"
                  aria-label="Scroll to bottom of list"
                >
                  <ArrowDown className="w-4 h-4" />
                </button>
              ) : null}
            </div>

            {/* Right column: detail panel — sticks to viewport while scrolling left list */}
            <div className="hidden min-w-0 xl:block">
              <div className="sticky top-[calc(var(--app-nav-height,56px)+0.5rem)]">
                <DataPanel
                  title="Raw Detail"
                  description={detailDescription}
                  loading={detailLoading && !turnDetail}
                  error={detailError}
                >
                  {!detailLoading && !turnDetail && !detailError ? (
                    <p className="text-body text-white/55">Select a turn from the navigator.</p>
                  ) : null}

                  {turnDetail ? (
                    <div className="space-y-3">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
                          <p className="text-caption uppercase tracking-[0.16em] text-white/45">Timestamp</p>
                          <p className="mt-2 text-body text-white/85">{formatFullTimestamp(detailCreatedAtRaw)}</p>
                        </div>
                        <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
                          <p className="text-caption uppercase tracking-[0.16em] text-white/45">Raw Timestamp</p>
                          <p className="mt-2 break-words font-mono text-caption text-white/70">{detailCreatedAtRaw || "-"}</p>
                        </div>
                      </div>

                      <TurnRequestMessages detail={turnDetail} />
                      <TurnEgressRequests detail={turnDetail} />
                      <div className="flex flex-wrap gap-2">
                        {turnDetail.status ? <StatusBadge tone={getHealthTone(turnDetail.status)}>{turnDetail.status}</StatusBadge> : null}
                        {turnDetail.animation ? <StatusBadge tone="neutral">▶ {turnDetail.animation}</StatusBadge> : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {detailTabs.filter((tab) => tab.visible).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setDetailTab(tab.id)}
                            className={`rounded-full border px-3 py-1.5 text-caption font-medium transition ${
                              detailTab === tab.id
                                ? "border-cyan-300/25 bg-cyan-400/[0.1] text-cyan-100"
                                : "border-white/12 bg-white/[0.03] text-white/70 hover:bg-white/[0.08]"
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}

                        {detailTab !== "error" ? (
                          <div className="ml-auto flex items-center gap-1">
                            {collapseOptions.map((option) => (
                              <button
                                key={`collapse-${option.label}`}
                                type="button"
                                onClick={() => setJsonCollapseLevel(option.value)}
                                className={`rounded border px-2 py-1 text-caption ${
                                  jsonCollapseLevel === option.value
                                    ? "border-cyan-300/25 bg-cyan-400/[0.1] text-cyan-100"
                                    : "border-white/12 bg-white/[0.03] text-white/70"
                                }`}
                              >
                                {option.label}
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </div>

                      <div className="rounded-2xl border border-white/[0.08] bg-black/20 p-3">
                        {renderDetailBody()}
                      </div>
                    </div>
                  ) : null}
                </DataPanel>
              </div>
            </div>
          </div>

        </div>
      )}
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
