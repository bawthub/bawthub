"use client";

import { useSearchParams } from "@/lib/routing";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Loader2,
  Pencil,
  RefreshCw,
  Save,
  Trash2,
  X,
} from "lucide-react";
import { Suspense, useCallback, useEffect, useState, type ReactNode } from "react";
import { Textarea } from "@/lib/ui";
import { formatFullTimestamp, toEpochMs } from "@/app/(app)/(dashboard)/tools/_lib/dates";
import {
  toolsApi,
  type SummariesResponse,
  type SummaryItem,
} from "@/app/tools/api";
import { type DateSortDirection } from "@/app/tools/DateSortIndicator";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import { useToolsContext } from "@/app/tools/useToolsContext";
import { historyQueries } from "./_lib/historyQueries";
import ToolsPageShell from "../_components/ToolsPageShell";
import PageHeader from "../_components/PageHeader";

type ActiveView = "history" | "summaries";

type ToolsHistoryItem = {
  id: string;
  role: string;
  content: string;
  timestamp: number | string;
  source?: "history" | "turn-log";
};

type ToolsHistoryResponse = {
  bot_id: string;
  messages: ToolsHistoryItem[];
  total_count: number;
  has_more: boolean;
  oldest_timestamp: number | null;
};

type TurnLogFallbackRecord = {
  id?: string;
  created_at?: string;
  user_prompt?: string;
  response_preview?: string;
};

function formatTimestamp(value?: number | string | null): string {
  return formatFullTimestamp(value);
}

function parsePositiveInt(value: string | null, fallback: number, min: number, max: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const whole = Math.floor(parsed);
  return Math.min(max, Math.max(min, whole));
}

function previewText(text: string, max = 140) {
  if (!text) return "-";
  if (text.length <= max) return text;
  return `${text.slice(0, max)}...`;
}

function normalizeHistoryPayload(payload: unknown, botId: string): ToolsHistoryResponse {
  if (Array.isArray(payload)) {
    const messages = payload
      .filter((item): item is { id?: unknown; role?: unknown; content?: unknown; timestamp?: unknown } => !!item && typeof item === "object")
      .map((item, index) => ({
        id: typeof item.id === "string" && item.id.trim() ? item.id : `history-${index}`,
        role: typeof item.role === "string" ? item.role : "assistant",
        content: typeof item.content === "string" ? item.content : "",
        timestamp:
          typeof item.timestamp === "number" || typeof item.timestamp === "string"
            ? item.timestamp
            : "",
        source: "history" as const,
      }))
      .filter((item) => item.content.trim());
    return {
      bot_id: botId,
      messages,
      total_count: messages.length,
      has_more: false,
      oldest_timestamp: null,
    };
  }

  if (payload && typeof payload === "object") {
    const record = payload as {
      bot_id?: unknown;
      messages?: unknown;
      total_count?: unknown;
      has_more?: unknown;
      oldest_timestamp?: unknown;
    };
    const messages = Array.isArray(record.messages)
      ? normalizeHistoryPayload(record.messages, botId).messages
      : [];
    return {
      bot_id: typeof record.bot_id === "string" ? record.bot_id : botId,
      messages,
      total_count: typeof record.total_count === "number" ? record.total_count : messages.length,
      has_more: Boolean(record.has_more),
      oldest_timestamp: typeof record.oldest_timestamp === "number" ? record.oldest_timestamp : null,
    };
  }

  return {
    bot_id: botId,
    messages: [],
    total_count: 0,
    has_more: false,
    oldest_timestamp: null,
  };
}

function mapTurnLogsToHistoryItems(turns: TurnLogFallbackRecord[]): ToolsHistoryItem[] {
  const expanded: ToolsHistoryItem[] = [];
  const chronological = [...turns].reverse();

  for (const turn of chronological) {
    const turnId = typeof turn.id === "string" && turn.id.trim() ? turn.id : `turn-${Math.random().toString(16).slice(2)}`;
    const createdAt = typeof turn.created_at === "string" ? turn.created_at : "";
    const userPrompt = typeof turn.user_prompt === "string" ? turn.user_prompt.trim() : "";
    const responsePreview = typeof turn.response_preview === "string" ? turn.response_preview.trim() : "";

    if (userPrompt) {
      expanded.push({
        id: `${turnId}-user`,
        role: "user",
        content: userPrompt,
        timestamp: createdAt,
        source: "turn-log",
      });
    }

    if (responsePreview) {
      expanded.push({
        id: `${turnId}-assistant`,
        role: "assistant",
        content: responsePreview,
        timestamp: createdAt,
        source: "turn-log",
      });
    }
  }

  return expanded;
}

function Panel({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-3xl border border-white/10 bg-black/20 p-4 backdrop-blur-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-body font-semibold text-white">{title}</h1>
          {description ? <p className="mt-1 text-caption text-white/55">{description}</p> : null}
        </div>
        {actions}
      </div>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function StatChip({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] px-3 py-2">
      <div className="text-caption uppercase tracking-[0.16em] text-white/45">{label}</div>
      <div className="mt-1 text-body font-semibold text-white">{value}</div>
    </div>
  );
}

export default function ToolsChatPage() {
  return (
    <Suspense fallback={<div className="p-4 text-body text-white/55">Loading...</div>}>
      <ToolsChatPageInner />
    </Suspense>
  );
}

function ToolsChatPageInner() {
  const searchParams = useSearchParams();
  const { selectedBot, selectedUser } = useToolsContext();
  const historyLimit = parsePositiveInt(searchParams.get("history_limit"), 80, 1, 500);
  const summaryLimit = parsePositiveInt(searchParams.get("summary_limit"), 60, 1, 500);
  const focus = searchParams.get("focus");
  const [history, setHistory] = useState<ToolsHistoryResponse | null>(null);
  const [summaries, setSummaries] = useState<SummariesResponse | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [summariesLoading, setSummariesLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [summariesError, setSummariesError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeView, setActiveView] = useState<ActiveView>(
    focus === "summaries" ? "summaries" : "history"
  );
  const [searchText, setSearchText] = useState("");
  const [historySortDirection, setHistorySortDirection] = useState<DateSortDirection>("desc");
  const [summarySortDirection, setSummarySortDirection] = useState<DateSortDirection>("desc");
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null);
  const [selectedSummaryId, setSelectedSummaryId] = useState<string | null>(null);
  const [editingSummaryId, setEditingSummaryId] = useState<string | null>(null);
  const [summaryDraft, setSummaryDraft] = useState("");
  const [savingSummary, setSavingSummary] = useState(false);
  const [deletingHistoryId, setDeletingHistoryId] = useState<string | null>(null);
  const [deletingSummaryId, setDeletingSummaryId] = useState<string | null>(null);

  // Sync activeView to the URL `focus` param during render so we don't fire
  // react-hooks/set-state-in-effect.
  const [prevFocus, setPrevFocus] = useState(focus);
  if (prevFocus !== focus) {
    setPrevFocus(focus);
    if (focus === "history" || focus === "summaries") {
      setActiveView(focus);
    }
  }

  const loadHistory = useCallback(async () => {
    if (!selectedBot) return;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      // Never drop the user filter: an empty result for user X must show the
      // empty state, not everyone's messages.
      const queries = historyQueries(selectedBot, selectedUser || "", historyLimit);
      const response = await fetch(`/api/chat/history?${queries.history}`, { cache: "no-store" });
      if (!response.ok) {
        throw new Error((await response.text()).trim() || "Failed to load history");
      }

      let normalized = normalizeHistoryPayload(await response.json(), selectedBot);

      if (normalized.messages.length === 0) {
        const turnLogResponse = await fetch(`/api/chat/turn-logs?${queries.turnLogs}`, { cache: "no-store" });

        if (turnLogResponse.ok) {
          const turnLogPayload = (await turnLogResponse.json()) as { turns?: TurnLogFallbackRecord[]; total_count?: number };
          const fallbackMessages = mapTurnLogsToHistoryItems(Array.isArray(turnLogPayload.turns) ? turnLogPayload.turns : []);
          if (fallbackMessages.length > 0) {
            normalized = {
              bot_id: selectedBot,
              messages: fallbackMessages,
              total_count: fallbackMessages.length,
              has_more: false,
              oldest_timestamp: null,
            };
          }
        }
      }

      setHistory(normalized);
      if (normalized.messages.length) {
        setSelectedHistoryId((current) => current || normalized.messages[0].id);
      } else {
        setSelectedHistoryId(null);
      }
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : "Failed to load history");
    } finally {
      setHistoryLoading(false);
    }
  }, [selectedBot, selectedUser, historyLimit]);

  const loadSummaries = useCallback(async () => {
    if (!selectedBot) return;
    setSummariesLoading(true);
    setSummariesError(null);
    try {
      const data = await toolsApi.getSummaries(selectedBot, summaryLimit);
      setSummaries(data);
      if (data.summaries?.length) {
        setSelectedSummaryId((current) => current || data.summaries[0].id);
      } else {
        setSelectedSummaryId(null);
      }
    } catch (err) {
      setSummariesError(err instanceof Error ? err.message : "Failed to load summaries");
    } finally {
      setSummariesLoading(false);
    }
  }, [selectedBot, summaryLimit]);

  useEffect(() => {
    if (!selectedBot) {
      // Defer the synchronous setState calls so they run in a callback
      // (react-hooks/set-state-in-effect).
      queueMicrotask(() => {
        setHistory(null);
        setSummaries(null);
        setSelectedHistoryId(null);
        setSelectedSummaryId(null);
      });
      return;
    }

    queueMicrotask(() => {
      setMessage(null);
      setError(null);
      setEditingSummaryId(null);
      setSummaryDraft("");

      void loadHistory();
      void loadSummaries();
    });
  }, [selectedBot, selectedUser, historyLimit, summaryLimit, loadHistory, loadSummaries]);

  const historyItems = [...(history?.messages || [])].sort((a, b) => {
    const delta = (toEpochMs(a.timestamp) ?? Number.NEGATIVE_INFINITY) - (toEpochMs(b.timestamp) ?? Number.NEGATIVE_INFINITY);
    return historySortDirection === "asc" ? delta : -delta;
  });

  const summaryItems = [...(summaries?.summaries || [])].sort((a, b) => {
    const aTime = toEpochMs(a.session_end_time ?? a.timestamp ?? a.session_start_time) ?? Number.NEGATIVE_INFINITY;
    const bTime = toEpochMs(b.session_end_time ?? b.timestamp ?? b.session_start_time) ?? Number.NEGATIVE_INFINITY;
    const delta = aTime - bTime;
    return summarySortDirection === "asc" ? delta : -delta;
  });

  const lowerSearch = searchText.trim().toLowerCase();
  const filteredHistory = lowerSearch
    ? historyItems.filter((item) =>
        [item.id, item.role, item.content]
          .join(" ")
          .toLowerCase()
          .includes(lowerSearch)
      )
    : historyItems;
  const filteredSummaries = lowerSearch
    ? summaryItems.filter((item) =>
        [
          item.id,
          item.method,
          item.content,
          item.session_start_time,
          item.session_end_time,
        ]
          .join(" ")
          .toLowerCase()
          .includes(lowerSearch)
      )
    : summaryItems;

  const selectedHistory =
    filteredHistory.find((item) => item.id === selectedHistoryId) ||
    filteredHistory[0] ||
    null;
  const selectedSummary =
    filteredSummaries.find((item) => item.id === selectedSummaryId) ||
    filteredSummaries[0] ||
    null;

  // Auto-select the first history/summary entry whenever the derived
  // "selected" value changes. Setting state during render (prev-value diff)
  // is the React-recommended way to react to derived-value changes without
  // tripping react-hooks/set-state-in-effect.
  const [prevSelectedHistoryId, setPrevSelectedHistoryId] = useState(selectedHistory?.id ?? null);
  if (selectedHistory && selectedHistory.id !== prevSelectedHistoryId) {
    setPrevSelectedHistoryId(selectedHistory.id);
    if (selectedHistory.id !== selectedHistoryId) {
      setSelectedHistoryId(selectedHistory.id);
    }
  }
  const [prevSelectedSummaryId, setPrevSelectedSummaryId] = useState(selectedSummary?.id ?? null);
  if (selectedSummary && selectedSummary.id !== prevSelectedSummaryId) {
    setPrevSelectedSummaryId(selectedSummary.id);
    if (selectedSummary.id !== selectedSummaryId) {
      setSelectedSummaryId(selectedSummary.id);
    }
  }

  const activeLoading = activeView === "history" ? historyLoading : summariesLoading;
  const activeError = activeView === "history" ? historyError : summariesError;

  const refreshActive = async () => {
    setMessage(null);
    setError(null);
    if (activeView === "history") {
      await loadHistory();
      return;
    }
    await loadSummaries();
  };

  const onDeleteHistory = async (messageId: string) => {
    if (!selectedBot) return;
    setDeletingHistoryId(messageId);
    setMessage(null);
    setError(null);
    try {
      await toolsApi.deleteHistoryMessage(messageId, selectedBot);
      setHistory((current) => {
        if (!current) return current;
        const nextMessages = current.messages.filter((item) => item.id !== messageId);
        return {
          ...current,
          messages: nextMessages,
          total_count: Math.max(0, current.total_count - 1),
        };
      });
      setSelectedHistoryId((current) => (current === messageId ? null : current));
      setMessage("History message deleted.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete history message");
    } finally {
      setDeletingHistoryId(null);
    }
  };

  const onDeleteSummary = async (summaryId: string) => {
    if (!selectedBot) return;
    setDeletingSummaryId(summaryId);
    setMessage(null);
    setError(null);
    try {
      await toolsApi.deleteSummary(summaryId, selectedBot);
      setSummaries((current) => {
        if (!current) return current;
        const nextSummaries = current.summaries.filter((item) => item.id !== summaryId);
        return {
          ...current,
          summaries: nextSummaries,
          total_count: Math.max(0, current.total_count - 1),
        };
      });
      if (selectedSummaryId === summaryId) {
        setSelectedSummaryId(null);
      }
      if (editingSummaryId === summaryId) {
        setEditingSummaryId(null);
        setSummaryDraft("");
      }
      setMessage("Summary deleted. Original messages are eligible to return to history.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete summary");
    } finally {
      setDeletingSummaryId(null);
    }
  };

  const startSummaryEdit = (summary: SummaryItem) => {
    setEditingSummaryId(summary.id);
    setSummaryDraft(summary.content || "");
    setMessage(null);
    setError(null);
  };

  const onSaveSummary = async (summaryId: string) => {
    if (!selectedBot) return;
    setSavingSummary(true);
    setMessage(null);
    setError(null);
    try {
      await toolsApi.updateSummary(summaryId, selectedBot, summaryDraft);
      setSummaries((current) => {
        if (!current) return current;
        return {
          ...current,
          summaries: current.summaries.map((item) =>
            item.id === summaryId ? { ...item, content: summaryDraft } : item
          ),
        };
      });
      setEditingSummaryId(null);
      setSummaryDraft("");
      setMessage("Summary updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Summary edit is not supported by the API");
    } finally {
      setSavingSummary(false);
    }
  };

  const detailPanel =
    activeView === "history" ? (
      <Panel
        title="History Detail"
        description="Full raw message content for the selected history row."
        actions={
          selectedHistory && selectedHistory.source !== "turn-log" ? (
            <button
              type="button"
              onClick={() => void onDeleteHistory(selectedHistory.id)}
              disabled={deletingHistoryId === selectedHistory.id}
              className="inline-flex items-center gap-1 rounded-lg border border-red-500/25 bg-red-500/10 px-2.5 py-1.5 text-caption text-red-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {deletingHistoryId === selectedHistory.id ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              Delete
            </button>
          ) : null
        }
      >
        {selectedHistory ? (
          <div className="space-y-4">
            <div className="grid gap-2 sm:grid-cols-3">
              <StatChip label="Role" value={selectedHistory.role} />
              <StatChip
                label="Timestamp"
                value={formatTimestamp(selectedHistory.timestamp)}
              />
              <StatChip label={selectedHistory.source === "turn-log" ? "Fallback Id" : "Message Id"} value={selectedHistory.id} />
            </div>

            {selectedHistory.source === "turn-log" ? (
              <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-caption text-amber-100/85">
                This row is coming from turn-log fallback data, not raw persisted history, so delete is disabled.
              </div>
            ) : null}

            <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4">
              <div className="text-caption uppercase tracking-[0.22em] text-white/45">
                Content
              </div>
              <div className="mt-3 whitespace-pre-wrap break-words text-body leading-relaxed text-white/85">
                {selectedHistory.content}
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] px-3 py-3 text-body text-white/55">
            Select a history row to inspect it here.
          </div>
        )}
      </Panel>
    ) : (
      <Panel
        title="Summary Detail"
        description="Inspect, edit, or delete the selected summary."
        actions={
          selectedSummary && editingSummaryId !== selectedSummary.id ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => startSummaryEdit(selectedSummary)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-caption text-white/75"
              >
                <Pencil className="h-3.5 w-3.5" />
                Edit
              </button>
              <button
                type="button"
                onClick={() => void onDeleteSummary(selectedSummary.id)}
                disabled={deletingSummaryId === selectedSummary.id}
                className="inline-flex items-center gap-1 rounded-lg border border-red-500/25 bg-red-500/10 px-2.5 py-1.5 text-caption text-red-100 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {deletingSummaryId === selectedSummary.id ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Trash2 className="h-3.5 w-3.5" />
                )}
                Delete
              </button>
            </div>
          ) : null
        }
      >
        {selectedSummary ? (
          <div className="space-y-4">
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              <StatChip label="Method" value={selectedSummary.method || "n/a"} />
              <StatChip
                label="Messages"
                value={selectedSummary.message_count ?? 0}
              />
              <StatChip
                label="Start"
                value={formatTimestamp(selectedSummary.session_start_time)}
              />
              <StatChip
                label="End"
                value={formatTimestamp(
                  selectedSummary.session_end_time || selectedSummary.timestamp
                )}
              />
            </div>

            <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-caption uppercase tracking-[0.22em] text-white/45">
                  Summary Content
                </div>
                <div className="text-caption text-white/40">{selectedSummary.id}</div>
              </div>

              {editingSummaryId === selectedSummary.id ? (
                <div className="mt-3 space-y-3">
                  <Textarea
                    autoGrow
                    minRows={3}
                    maxRows={10}
                    value={summaryDraft}
                    onChange={(event) => setSummaryDraft(event.target.value)}
                    className="!rounded-lg !border-white/10 !bg-black/20 !px-3 !py-2"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void onSaveSummary(selectedSummary.id)}
                      disabled={savingSummary}
                      className="inline-flex items-center gap-1 rounded-lg border border-cyan-400/30 bg-cyan-500/10 px-3 py-2 text-body text-cyan-100 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {savingSummary ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Save className="h-4 w-4" />
                      )}
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingSummaryId(null);
                        setSummaryDraft("");
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-body text-white/75"
                    >
                      <X className="h-4 w-4" />
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 whitespace-pre-wrap break-words text-body leading-relaxed text-white/85">
                  {selectedSummary.content}
                </div>
              )}
            </div>

            <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-caption text-amber-100/85">
              Deleting a summary removes the summary record and makes the original messages eligible to return to the raw history view.
            </div>
          </div>
        ) : (
          <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] px-3 py-3 text-body text-white/55">
            Select a summary to inspect it here.
          </div>
        )}
      </Panel>
    );

  const activeSortDirection = activeView === "history" ? historySortDirection : summarySortDirection;
  useToolsPageControls("/chat/history", {
    bot: {},
    search: {
      label: activeView === "history" ? "Search messages" : "Search summaries",
      value: searchText, onChange: setSearchText,
    },
    choices: [{
      label: "Chat history view", value: activeView, view: true,
      onChange: (value) => setActiveView(value as ActiveView),
      options: [
        { value: "history", label: `History ${history?.total_count ?? 0}` },
        { value: "summaries", label: `Summaries ${summaries?.total_count ?? 0}` },
      ],
    }],
    count: `${activeView === "history" ? filteredHistory.length : filteredSummaries.length} loaded`,
    actions: [
      { label: activeSortDirection === "desc" ? "Newest first" : "Oldest first",
        Icon: activeSortDirection === "desc" ? ArrowDownWideNarrow : ArrowUpNarrowWide,
        onClick: () => (activeView === "history" ? setHistorySortDirection : setSummarySortDirection)(
          (current) => (current === "desc" ? "asc" : "desc")) },
      { label: "Refresh", Icon: RefreshCw, disabled: !selectedBot || activeLoading, busy: activeLoading,
        onClick: () => void refreshActive() },
    ],
  });

  return (
    <ToolsPageShell header={<PageHeader title="Chat History" description="Message history and summaries" />}>
      {activeError ? (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-caption text-red-200">
          {activeError}
        </div>
      ) : null}

      {message ? (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-body text-emerald-200">
          {message}
        </div>
      ) : null}
      {error ? (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-body text-red-200">
          {error}
        </div>
      ) : null}

      {/* Two-column layout: list left, sticky detail right */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(20rem,32rem)_minmax(0,1fr)]">
        {/* Left: card list */}
        <div className="space-y-2">
          {activeView === "history"
            ? filteredHistory.map((item) => {
                const selected = selectedHistory?.id === item.id;
                return (
                  <div key={item.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedHistoryId(item.id)}
                      className={`block w-full rounded-2xl border px-3 py-2.5 text-left transition ${
                        selected
                          ? "border-cyan-300/25 bg-cyan-400/[0.08]"
                          : "border-white/[0.08] bg-white/[0.025] hover:border-cyan-300/20"
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2 text-caption text-white/45">
                        <span className="rounded bg-white/10 px-2 py-0.5">{item.role}</span>
                        <span>{formatTimestamp(item.timestamp)}</span>
                      </div>
                      <div className="mt-2 text-body text-white/85 whitespace-pre-wrap break-words">
                        {previewText(item.content, 180)}
                      </div>
                      <div className="mt-1 text-caption text-white/40">{item.id}</div>
                    </button>
                    {selected ? (
                      <div className="mt-2 lg:hidden">{detailPanel}</div>
                    ) : null}
                  </div>
                );
              })
            : filteredSummaries.map((item) => {
                const selected = selectedSummary?.id === item.id;
                return (
                  <div key={item.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedSummaryId(item.id)}
                      className={`block w-full rounded-2xl border px-3 py-2.5 text-left transition ${
                        selected
                          ? "border-cyan-300/25 bg-cyan-400/[0.08]"
                          : "border-white/[0.08] bg-white/[0.025] hover:border-cyan-300/20"
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2 text-caption text-white/45">
                        <span className="rounded bg-white/10 px-2 py-0.5">
                          {item.method || "n/a"}
                        </span>
                        <span>{item.message_count ?? 0} msgs</span>
                      </div>
                      <div className="mt-2 text-caption text-white/45">
                        {formatTimestamp(item.session_start_time)} to{" "}
                        {formatTimestamp(item.session_end_time || item.timestamp)}
                      </div>
                      <div className="mt-2 text-body text-white/85 whitespace-pre-wrap break-words">
                        {previewText(item.content, 180)}
                      </div>
                      <div className="mt-1 text-caption text-white/40">{item.id}</div>
                    </button>
                    {selected ? (
                      <div className="mt-2 lg:hidden">{detailPanel}</div>
                    ) : null}
                  </div>
                );
              })}

          {!activeLoading &&
          ((activeView === "history" && !filteredHistory.length) ||
            (activeView === "summaries" && !filteredSummaries.length)) ? (
            <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] px-3 py-3 text-body text-white/55">
              No {activeView} results.
            </div>
          ) : null}
        </div>

        {/* Right: sticky scrollable detail */}
        <div className="hidden lg:block">
          <div className="sticky max-h-[calc(100vh-var(--app-nav-height,56px)-var(--ops-strip-offset,0px)-1rem)] top-[calc(var(--app-nav-height,56px)+var(--ops-strip-offset,0px)+0.5rem)] overflow-y-auto overscroll-contain scrollbar-hide rounded-3xl">
            {detailPanel}
          </div>
        </div>
      </div>

    </ToolsPageShell>
  );
}
