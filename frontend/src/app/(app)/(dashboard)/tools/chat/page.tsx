"use client";

import Link from "@/lib/AppLink";
import { useSearchParams } from "@/lib/routing";
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Loader2,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Suspense, useState, type ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { formatFullTimestamp, toEpochMs } from "@/app/(app)/(dashboard)/tools/_lib/dates";
import { toolsApi } from "@/app/tools/api";
import { type DateSortDirection } from "@/app/tools/DateSortIndicator";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import { useToolsContext } from "@/app/tools/useToolsContext";
import { memorySummariesHref } from "../memory/_lib/summaryList";
import { historyQueries } from "./_lib/historyQueries";
import ToolsPageShell from "../_components/ToolsPageShell";
import PageHeader from "../_components/PageHeader";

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

async function fetchHistory(bot: string, user: string, limit: number, signal: AbortSignal): Promise<ToolsHistoryResponse> {
  const queries = historyQueries(bot, user, limit);
  const response = await fetch(`/api/chat/history?${queries.history}`, { cache: "no-store", signal });
  if (!response.ok) throw new Error((await response.text()).trim() || "Failed to load history");
  const history = normalizeHistoryPayload(await response.json(), bot);
  if (history.messages.length > 0) return history;

  const turnLogs = await fetch(`/api/chat/turn-logs?${queries.turnLogs}`, { cache: "no-store", signal });
  if (!turnLogs.ok) return history;
  const { turns } = (await turnLogs.json()) as { turns?: TurnLogFallbackRecord[] };
  const messages = mapTurnLogsToHistoryItems(Array.isArray(turns) ? turns : []);
  return messages.length === 0 ? history
    : { bot_id: bot, messages, total_count: messages.length, has_more: false, oldest_timestamp: null };
}

/** Delete asks once more in place, as on the memory page. */
function DeleteButton({ confirming, busy, onAsk, onCancel, onDelete }: {
  confirming: boolean; busy: boolean; onAsk: () => void; onCancel: () => void; onDelete: () => void;
}) {
  const danger = "inline-flex items-center gap-1 rounded-lg border border-red-500/25 bg-red-500/10 px-2.5 py-1.5 text-caption text-red-100 disabled:cursor-not-allowed disabled:opacity-50";
  if (!confirming) {
    return (
      <button type="button" onClick={onAsk} disabled={busy} className={danger}>
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
        Delete
      </button>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <button type="button" onClick={onDelete} className={danger}>
        <Trash2 className="h-3.5 w-3.5" />
        Confirm delete
      </button>
      <button type="button" onClick={onCancel}
        className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-caption text-white/75">
        Cancel
      </button>
    </div>
  );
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

/** Summaries live on the Memory page; an old link to them here lands there. */
function ToolsChatPageInner() {
  const params = useSearchParams();
  const { selectedBot } = useToolsContext();
  // The link's own bot wins: the selected one hasn't caught up with it yet.
  if (params.get("focus") === "summaries")
    return <Navigate to={memorySummariesHref(params.get("bot")?.trim() || selectedBot)} replace />;
  return <ChatHistory />;
}

function ChatHistory() {
  const searchParams = useSearchParams();
  const { selectedBot, selectedUser } = useToolsContext();
  const queryClient = useQueryClient();
  const historyLimit = parsePositiveInt(searchParams.get("history_limit"), 80, 1, 500);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchText, setSearchText] = useState("");
  const [historySortDirection, setHistorySortDirection] = useState<DateSortDirection>("desc");
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [deletingHistoryId, setDeletingHistoryId] = useState<string | null>(null);

  // Rows are read per bot and user, so a slow answer never lands in another
  // bot's list. `selectedUser` stays in the key: an empty result for user X
  // must show the empty state, not everyone's messages.
  const historyKey = ["tools-chat-history", selectedBot, selectedUser || "", historyLimit] as const;
  const historyQuery = useQuery({
    queryKey: historyKey, enabled: !!selectedBot, staleTime: 0,
    queryFn: ({ signal }) => fetchHistory(selectedBot!, selectedUser || "", historyLimit, signal),
  });
  const history = historyQuery.data ?? null;

  // Another bot or user starts clean: no open delete question or notice.
  const scope = `${selectedBot ?? ""}|${selectedUser ?? ""}`;
  const [prevScope, setPrevScope] = useState(scope);
  if (prevScope !== scope) {
    setPrevScope(scope);
    setMessage(null);
    setError(null);
    setConfirmingDeleteId(null);
    setSelectedHistoryId(null);
  }

  const historyItems = [...(history?.messages || [])].sort((a, b) => {
    const delta = (toEpochMs(a.timestamp) ?? Number.NEGATIVE_INFINITY) - (toEpochMs(b.timestamp) ?? Number.NEGATIVE_INFINITY);
    return historySortDirection === "asc" ? delta : -delta;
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

  const selectedHistory =
    filteredHistory.find((item) => item.id === selectedHistoryId) ||
    filteredHistory[0] ||
    null;

  // Auto-select the first history entry whenever the derived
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
  const loading = historyQuery.isFetching;
  const loadError = historyQuery.error ? historyQuery.error.message || "Failed to load history" : null;

  const refresh = async () => {
    setMessage(null);
    setError(null);
    await historyQuery.refetch();
  };

  const onDeleteHistory = async (messageId: string) => {
    if (!selectedBot) return;
    setConfirmingDeleteId(null);
    setDeletingHistoryId(messageId);
    setMessage(null);
    setError(null);
    try {
      await toolsApi.deleteHistoryMessage(messageId, selectedBot);
      queryClient.setQueryData<ToolsHistoryResponse>(historyKey, (current) => {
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

  const detailPanel = (
    <Panel
      title="History Detail"
      description="Full raw message content for the selected history row."
      actions={
        selectedHistory && selectedHistory.source !== "turn-log" ? (
          <DeleteButton
            confirming={confirmingDeleteId === selectedHistory.id}
            busy={deletingHistoryId === selectedHistory.id}
            onAsk={() => setConfirmingDeleteId(selectedHistory.id)}
            onCancel={() => setConfirmingDeleteId(null)}
            onDelete={() => void onDeleteHistory(selectedHistory.id)}
          />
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
  );

  useToolsPageControls("/chat/history", {
    bot: {},
    search: { label: "Search messages", value: searchText, onChange: setSearchText },
    count: `${filteredHistory.length} loaded`,
    actions: [
      { label: historySortDirection === "desc" ? "Newest first" : "Oldest first",
        Icon: historySortDirection === "desc" ? ArrowDownWideNarrow : ArrowUpNarrowWide,
        onClick: () => setHistorySortDirection((current) => (current === "desc" ? "asc" : "desc")) },
      { label: "Refresh", Icon: RefreshCw, disabled: !selectedBot || loading, busy: loading,
        onClick: () => void refresh() },
    ],
  });

  return (
    <ToolsPageShell header={<PageHeader title="Chat History" description="Message history" statusBar={
      <Link href={memorySummariesHref(selectedBot)}
        className="-mx-2 inline-flex min-h-11 items-center rounded-lg px-2 text-caption text-cyan-200 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-cyan-300">
        Summaries are in Memory →
      </Link>
    } />}>
      {loadError ? (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-caption text-red-200">
          {loadError}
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
          {filteredHistory.map((item) => {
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
          })}

          {!loading && !filteredHistory.length ? (
            <div className="rounded-2xl border border-white/[0.08] bg-white/[0.025] px-3 py-3 text-body text-white/55">
              No history results.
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
