"use client";

/**
 * Who a recalled record is from, how to open it, and the coverage chips under
 * a recall result (TASK-1519). With a result handle, each chip opens the list
 * of records that source read (TASK-1569), fetched lazily from the UI-only
 * drill-down endpoint so the bot-facing packet never grows (TASK-1555). Works
 * for every status, including insufficient_evidence and no_match.
 *
 * Each list and each card's speaker lookup reads under its own view nonce
 * (recallEvidenceQueries), so a view only ever shows what it read itself.
 */

import React, { useEffect, useId, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ChevronDown, Loader2 } from "lucide-react";
import { BotChip } from "@/lib/bots/BotChip";
import { formatMessageTimestamp } from "./chatTimestamps";
import { useChatPaneBot } from "./chatPaneBot";
import { useAppStore } from "@/lib/useAppStore";
import { useRelayParty } from "../notifications/InterBotRelay";
import { asBotSlug } from "@/lib/botSlug";
import { useNavigateToBot } from "../useNavigateToBot";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { TaskStatusBadge, TaskTag } from "@/app/tasks/TaskTag";
import { TASK_STATUSES, type TaskStatus } from "@/lib/taskStatuses";
import { coverageTone, humanizeCode, recallSourceLabel, type CoverageTone, type RecallCoverage } from "./recallResult";
import { recordTaskRef, speakerParty } from "./recallRecordRefs";
import { EVIDENCE_UNAVAILABLE, EvidenceUnavailableError, evidenceKey, type EvidenceEntry } from "./recallEvidenceApi";
import {
  citedSpeakers,
  evidenceListOptions,
  evidenceListState,
  evidenceSummaryOptions,
  newViewNonce,
  type EvidenceListState,
} from "./recallEvidenceQueries";

export const TONE: Record<CoverageTone, { pill: string; text: string }> = {
  success: { pill: "border-emerald-400/30 bg-emerald-500/12 text-emerald-200", text: "text-emerald-200/80" },
  neutral: { pill: "border-slate-300/25 bg-slate-400/10 text-slate-200", text: "text-slate-200/75" },
  warning: { pill: "border-amber-400/35 bg-amber-500/12 text-amber-200", text: "text-amber-100/80" },
  danger: { pill: "border-rose-400/35 bg-rose-500/12 text-rose-200", text: "text-rose-100/80" },
};

const ACTION =
  "inline-flex min-h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-caption font-medium text-white/60 hover:bg-white/[0.06] hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60";

const TASK_STATUS_SET: ReadonlySet<string> = new Set(TASK_STATUSES);

/** The bot and user this view reads as, plus its own nonce. */
function useEvidenceView() {
  const botId = useChatPaneBot() ?? "";
  const userId = useAppStore((state) => state.selectedUser) ?? "";
  // One nonce per mounted view; React keeps it across re-renders and
  // StrictMode replays, and a remount gets a new one.
  const [view] = useState(newViewNonce);
  return { botId, userId, view, ready: !!botId && !!userId };
}

/**
 * Speaker per cited record (`<source>:<id>` → speaker), for the findings.
 * The findings are visible as soon as the card body is, so this is the one
 * request a card makes before any chip is opened. Without a handle, or when
 * the read fails, the findings show without a speaker.
 */
export function useRecallSpeakers(handle: string | undefined, enabled: boolean): ReadonlyMap<string, string> {
  const { botId, userId, view } = useEvidenceView();
  const summary = useQuery({
    ...evidenceSummaryOptions({ handle: handle ?? "", botId, userId, view }),
    enabled: enabled && !!handle && !!botId && !!userId,
  });
  const failed = summary.isError;
  const data = summary.data;
  return useMemo(() => citedSpeakers(data, failed), [data, failed]);
}

function PartyChip({ slug }: { slug: string }) {
  const party = useRelayParty(slug);
  return (
    <BotChip name={party.name} palette={party.palette} avatar={party.bot?.avatar}
      avatarRender={party.bot?.avatar_render} size="xs" variant="plain" uppercase={false} />
  );
}

/** Who wrote a record and, when different, whose conversation it is in. */
export function RecordParty({ speaker, sourceBot }: { speaker?: string; sourceBot?: string }) {
  const who = speakerParty(speaker, sourceBot);
  const sameBot = who?.kind === "bot" && who.slug === sourceBot;
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      {who?.kind === "bot" && <PartyChip slug={who.slug} />}
      {who?.kind === "role" && <span className="font-medium text-white/75">{who.label}</span>}
      {who && sourceBot && !sameBot && <span className="text-white/40">in</span>}
      {sourceBot && !sameBot && <PartyChip slug={sourceBot} />}
    </span>
  );
}

/** Open a message in its chat or a task in the task modal; null when neither applies. */
export function useOpenRecord(source: string, id: string, sourceBot?: string, sessionId?: string): (() => void) | null {
  const navigateToBot = useNavigateToBot();
  const party = useRelayParty(sourceBot ?? "");
  const botSlug = asBotSlug(sourceBot, party.bot ? [party.bot] : []);
  const task = recordTaskRef(source, id);
  if (task) return () => useTaskModalStore.getState().openTask(task);
  if (source === "messages" && botSlug && sessionId) {
    return () => navigateToBot(botSlug, { surface: "chat", thread: sessionId, message: id });
  }
  return null;
}

function OpenButton({ entry }: { entry: EvidenceEntry }) {
  const open = useOpenRecord(entry.source, entry.id, entry.sourceBot, entry.sessionId);
  if (!open || !entry.available || entry.speaker === "dream") return null;
  const task = recordTaskRef(entry.source, entry.id);
  return (
    <button type="button" className={ACTION}
      onClick={(event) => { event.stopPropagation(); open(); }}
      aria-label={task ? `Open ${task}` : "Open source message in chat"}>
      Open <ArrowUpRight className="h-3 w-3" aria-hidden />
    </button>
  );
}

function EvidenceRow({ entry }: { entry: EvidenceEntry }) {
  const when = entry.at ? formatMessageTimestamp(entry.at) : null;
  const task = recordTaskRef(entry.source, entry.id);
  const part = task && entry.id.length > task.length ? entry.id.slice(task.length + 1) : null;
  const status = entry.status && TASK_STATUS_SET.has(entry.status) ? (entry.status as TaskStatus) : null;
  return (
    <li className="min-w-0 space-y-0.5 border-t border-white/[0.05] py-1.5 first:border-t-0" data-evidence-entry={evidenceKey(entry.source, entry.id)}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-white/55">
        {task && <TaskTag shortId={task} />}
        {status && <TaskStatusBadge status={status} icon={false} />}
        {part && <span className="min-w-0 truncate font-mono text-white/45" title={part}>{part}</span>}
        {!task && <RecordParty speaker={entry.speaker} sourceBot={entry.sourceBot} />}
        {when && <time dateTime={entry.at} title={when.full}>{when.short}</time>}
        {entry.cited && <span className="rounded bg-cyan-400/10 px-1 text-caption font-medium text-cyan-200/85">quoted</span>}
        <span className="ml-auto" />
        <OpenButton entry={entry} />
      </div>
      {entry.available ? (
        <p className="text-caption leading-[1.45] text-white/75 whitespace-pre-wrap break-words [overflow-wrap:anywhere] line-clamp-3">
          {entry.snippet || <span className="italic text-white/45">No text</span>}
          {entry.more && <span className="text-white/40">…</span>}
        </p>
      ) : (
        <p className="text-caption italic text-white/45">No longer available to this bot.</p>
      )}
    </li>
  );
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export type EvidenceListBodyProps = {
  state: EvidenceListState;
  ready: boolean;
  unavailable: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  moreFailed: boolean;
  onMore: () => void;
  onRetry: () => void;
};

/** What an opened chip shows for a given list state; exported for render tests. */
export function EvidenceListBody({ state, ready, unavailable, hasMore, loadingMore, moreFailed, onMore, onRetry }: EvidenceListBodyProps) {
  if (state.kind === "failed") {
    return (
      <p className="flex flex-wrap items-center gap-2 text-white/55">
        {unavailable ? EVIDENCE_UNAVAILABLE : "Couldn't load the record list."}
        {!unavailable && (
          <button type="button" className={ACTION} onClick={(event) => { event.stopPropagation(); onRetry(); }}>Retry</button>
        )}
      </p>
    );
  }
  if (!ready) return <p className="text-white/50">Pick a user to see the records.</p>;
  if (state.kind !== "rows") {
    return <p className="flex items-center gap-1.5 text-white/55"><Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Loading records…</p>;
  }
  const { first, rows } = state;
  const facts = [
    `${plural(first.total, "record")} read`,
    first.withheldNow > 0 ? `${first.withheldNow} withheld` : null,
    first.omitted > 0 ? `list capped, ${first.omitted} not kept` : null,
  ].filter(Boolean).join(" · ");
  return (
    <>
      <p className="text-white/55">{facts}</p>
      {rows.length > 0 ? (
        <ul className="min-w-0">{rows.map((entry, index) => <EvidenceRow key={`${index}:${entry.id}`} entry={entry} />)}</ul>
      ) : (
        <p className="text-white/45">Nothing from this source to show.</p>
      )}
      {hasMore && (
        <button type="button" className={ACTION} disabled={loadingMore}
          onClick={(event) => { event.stopPropagation(); onMore(); }}>
          {loadingMore ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : <ChevronDown className="h-3 w-3" aria-hidden />}
          Show more ({first.total - rows.length} left)
        </button>
      )}
      {moreFailed && <p className="text-white/50">Couldn't load more.</p>}
    </>
  );
}

/** Lazily paged list of the records one source read for this recall. */
export function EvidenceList({ handle, source, id }: { handle: string; source: string; id?: string }) {
  const { botId, userId, view, ready } = useEvidenceView();
  const options = useMemo(() => evidenceListOptions({ handle, source, botId, userId, view }), [handle, source, botId, userId, view]);
  const list = useInfiniteQuery(options);
  const queryClient = useQueryClient();
  const state = evidenceListState(list.data?.pages, list.isError ? list.error : null, list.isFetchNextPageError);
  // Pages read under different policies: start over from the first page.
  const policyChanged = state.kind === "changed";
  const { queryKey } = options;
  useEffect(() => {
    if (policyChanged) void queryClient.resetQueries({ queryKey, exact: true });
  }, [policyChanged, queryClient, queryKey]);
  return (
    <div id={id} role="region" aria-label={`${recallSourceLabel(source)} records read`}
      className="min-w-0 space-y-1 rounded border border-white/[0.06] bg-white/[0.02] px-2 py-1.5 text-caption"
      onClick={(event) => event.stopPropagation()}>
      <EvidenceListBody state={state} ready={ready} unavailable={list.error instanceof EvidenceUnavailableError}
        hasMore={list.hasNextPage} loadingMore={list.isFetchingNextPage} moreFailed={list.isFetchNextPageError}
        onMore={() => void list.fetchNextPage()} onRetry={() => void list.refetch()} />
    </div>
  );
}

function chipText(item: RecallCoverage): string {
  return [
    `${recallSourceLabel(item.source)} · ${humanizeCode(item.status)}`,
    item.records != null ? plural(item.records, "record") : null,
    item.withheld ? `${item.withheld} withheld` : null,
  ].filter(Boolean).join(" · ");
}

/** Sources searched; with a handle, each chip opens what that source read. */
export function CoverageChips({ coverage, handle }: { coverage: RecallCoverage[]; handle?: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const panelId = useId();
  if (coverage.length === 0) return null;
  return (
    <div className="min-w-0 space-y-1.5">
      <ul className="flex flex-wrap gap-1" aria-label="Sources searched">
        {coverage.map((item) => {
          const pill = `rounded border px-1.5 py-px text-caption ${TONE[coverageTone(item.status)].pill}`;
          const title = item.errorCode ? humanizeCode(item.errorCode) : undefined;
          if (!handle) return <li key={item.source} className={pill} title={title}>{chipText(item)}</li>;
          const expanded = open === item.source;
          return (
            <li key={item.source}>
              <button type="button" aria-expanded={expanded} aria-controls={expanded ? panelId : undefined}
                title={title ?? "Show the records this source read"}
                onClick={(event) => { event.stopPropagation(); setOpen(expanded ? null : item.source); }}
                className={`${pill} inline-flex min-h-6 items-center gap-1 hover:brightness-125 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60`}>
                {chipText(item)}
                <ChevronDown className={`h-2.5 w-2.5 transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
      {/* Keyed by source: switching chips mounts a new view with a new nonce. */}
      {open && handle && <EvidenceList key={open} handle={handle} source={open} id={panelId} />}
    </div>
  );
}
