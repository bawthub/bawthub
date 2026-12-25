import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Loader2, RefreshCw, Search, Trash2 } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { toolsApi, type SummaryItem } from "@/app/tools/api";
import type { DateSortDirection } from "@/app/tools/DateSortIndicator";
import { memoryKeys } from "../_lib/memoryKeys";
import { formatTimeRange, msgCount, SUMMARIES_ANCHOR, visibleSummaries } from "../_lib/summaryList";
import { Btn, inp } from "./memoryUi";

/**
 * The one list of a bot's conversation summaries (TASK-4067). Mount it with
 * `key={botId}`: the open confirmation and notice belong to that bot, and rows
 * are read per bot, so a slow reply never shows or deletes another bot's.
 */
export default function SummaryList({ botId }: { botId: string }) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: memoryKeys.summaries(botId), queryFn: () => toolsApi.getSummaries(botId),
    staleTime: 0, refetchOnWindowFocus: true,
  });
  const [filter, setFilter] = useState("");
  const [direction, setDirection] = useState<DateSortDirection>("desc");
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const section = useRef<HTMLElement>(null);
  const { hash, key } = useLocation();
  useEffect(() => {
    if (hash === `#${SUMMARIES_ANCHOR}`) section.current?.scrollIntoView({ block: "start" });
  }, [hash, key]);

  const all = query.data?.summaries ?? [];
  const shown = visibleSummaries(all, filter, direction);
  const needle = filter.trim();

  // Shown where the row is or was, so it's in view however far down the list.
  const noticeAt = notice ? noticeIndex(notice, shown) : -1;
  const noticeBox = notice ? (
    <p
      role={notice.ok ? "status" : "alert"}
      className={`rounded-xl border px-3 py-2 text-caption ${notice.ok
        ? "border-emerald-500/20 bg-emerald-500/5 text-emerald-100" : "border-red-500/25 bg-red-500/5 text-red-200"}`}
    >
      {notice.text}
    </p>
  ) : null;

  const remove = async (id: string) => {
    const next = shown[shown.findIndex((s) => s.id === id) + 1]?.id ?? null;
    setDeletingId(id);
    setNotice(null);
    try {
      const r = await toolsApi.deleteSummary(id, botId);
      if (r.success === false) throw new Error(r.detail || "The summary couldn't be deleted.");
      // The count is what the server says it restored.
      const restored = r.messages_restored ?? 0;
      setConfirmingId(null);
      setNotice({ ok: true, before: next, text: `Summary deleted. ${messages(restored)} went back into chat history.` });
      await queryClient.invalidateQueries({ queryKey: memoryKeys.bot(botId) });
    } catch (e) {
      setNotice({ ok: false, before: id, text: e instanceof Error ? e.message : "The summary couldn't be deleted." });
    } finally {
      setDeletingId(null);
    }
  };

  const SortIcon = direction === "desc" ? ArrowDownWideNarrow : ArrowUpNarrowWide;
  return (
    <section
      ref={section}
      id={SUMMARIES_ANCHOR}
      className="scroll-mt-[calc(var(--app-nav-height,56px)+var(--ops-strip-offset,0px)+0.5rem)] rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3"
    >
      <div className="flex flex-col gap-2 @xl:flex-row @xl:items-center @xl:justify-between">
        <h2 className="text-body font-semibold text-white">
          Summaries
          {query.data ? (
            <span className="ml-1.5 text-caption font-normal text-white/45">
              ({needle ? `${shown.length} of ${all.length}` : all.length})
            </span>
          ) : null}
        </h2>
        <div className="flex items-center gap-1.5">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Filter summaries</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-white/45" aria-hidden />
            <input
              type="search"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter…"
              className={`${inp} !py-1 !pl-7 !text-caption`}
            />
          </label>
          <Btn onClick={() => setDirection((d) => (d === "desc" ? "asc" : "desc"))} className="shrink-0">
            <SortIcon className="h-3 w-3" aria-hidden /> {direction === "desc" ? "Newest first" : "Oldest first"}
          </Btn>
          <Btn onClick={() => void query.refetch()} disabled={query.isFetching} className="shrink-0">
            <RefreshCw className={`h-3 w-3 ${query.isFetching ? "animate-spin" : ""}`} aria-hidden /> Refresh
          </Btn>
        </div>
      </div>

      {query.error ? <p role="alert" className="mt-2 text-caption text-red-300">{query.error.message || "Couldn't load summaries."}</p> : null}

      <div className="mt-2 space-y-1.5">
        {shown.map((s, i) => (
          <Fragment key={s.id}>
            {i === noticeAt ? noticeBox : null}
            <SummaryRow
              summary={s}
              query={needle}
              confirming={confirmingId === s.id}
              deleting={deletingId === s.id}
              onAsk={() => { setNotice(null); setConfirmingId(s.id); }}
              onCancel={() => setConfirmingId(null)}
              onDelete={() => void remove(s.id)}
            />
          </Fragment>
        ))}
        {noticeAt === shown.length ? noticeBox : null}
      </div>
      {query.isPending ? (
        <p className="mt-4 flex items-center justify-center gap-1.5 text-caption text-white/50">
          <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Loading summaries…
        </p>
      ) : !shown.length && !query.error ? (
        <p className="mt-4 text-center text-caption text-white/50">
          {needle ? `No summaries matching "${needle}".` : "No summaries yet. Older conversations are summarized as they age."}
        </p>
      ) : null}
    </section>
  );
}

/** `before`: the row it sits above; null for the end of the list. */
type Notice = { ok: boolean; text: string; before: string | null };

function noticeIndex({ before }: Notice, shown: SummaryItem[]): number {
  if (before === null) return shown.length;
  // Filtered away since: the top of the list.
  return Math.max(0, shown.findIndex((s) => s.id === before));
}

const messages = (n: number) => `${n} original message${n === 1 ? "" : "s"}`;

function SummaryRow({ summary: s, query, confirming, deleting, onAsk, onCancel, onDelete }: {
  summary: SummaryItem; query: string; confirming: boolean; deleting: boolean;
  onAsk: () => void; onCancel: () => void; onDelete: () => void;
}) {
  const count = s.message_count ?? 0;
  return (
    <div className="rounded-xl border border-white/[0.06] bg-white/[0.015] px-3 py-2.5 transition-colors hover:border-white/12 hover:bg-white/[0.03]">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1 text-caption text-white/50">
          <span className="text-white/70 tabular-nums">{formatTimeRange(s.session_start_time ?? s.timestamp, s.session_end_time)}</span>
          <span className="text-white/55">{msgCount(count)}</span>
          <span><span className="text-white/62">{(s.content?.length ?? 0).toLocaleString()}</span> <span className="text-white/45">chars</span></span>
          {s.method ? <span className="text-white/45">{s.method}</span> : null}
        </div>
        {confirming ? null : (
          <Btn tone="danger" onClick={onAsk} className="shrink-0"><Trash2 className="h-3 w-3" aria-hidden /> Delete</Btn>
        )}
      </div>
      <p className="mt-1.5 whitespace-pre-wrap break-words text-caption leading-relaxed text-white/80">
        <HighlightText text={s.content || "—"} query={query} />
      </p>
      {confirming ? (
        <div className="mt-2.5 rounded-2xl border border-red-500/25 bg-red-500/5 p-2.5 text-caption text-red-200">
          <p>Delete this summary? Its {messages(count)} {count === 1 ? "goes" : "go"} back into chat history.</p>
          <div className="mt-2 flex gap-1.5">
            <Btn tone="danger" onClick={onDelete} busy={deleting}>
              {deleting ? null : <Trash2 className="h-3 w-3" aria-hidden />} Delete summary
            </Btn>
            <Btn onClick={onCancel} disabled={deleting}>Cancel</Btn>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function HighlightText({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    <>
      {text.split(new RegExp(`(${escaped})`, "gi")).map((part, i) =>
        part.toLowerCase() === query.toLowerCase()
          ? <mark key={i} className="rounded-sm bg-cyan-400/30 px-0.5 text-cyan-100">{part}</mark>
          : part)}
    </>
  );
}
