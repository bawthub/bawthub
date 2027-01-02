"use client";

import { useEffect, useId, useRef, useState } from "react";
import { PopupShell } from "@/lib/ui/PopupShell";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, RotateCcw, X } from "lucide-react";
import { useBotBySlug } from "@/lib/useBots";
import { getPalette } from "@/lib/botColorUtils";
import { asBotSlug } from "@/lib/botSlug";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import { busyClick } from "@/lib/pressFeedback";
import { continuityStatusLabel, fetchSessionDetails, sessionDetailsUrl, sessionRecordPresentation, type SessionDetails } from "./sessionDetailsApi";
import { SessionContinuityTranscript } from "./SessionContinuityTranscript";
import { sessionDateLabel } from "./sessionDetailsPresentation";

export interface SessionDetailsDialogProps {
  sessionId: string;
  botId: string;
  userId: string | null;
  open: boolean;
  onClose: (reason?: "dismiss" | "navigate") => void;
}

const COMPACT = "inline-flex h-7 items-center justify-center gap-1 rounded-md px-2 text-caption font-medium btn-raised btn-edged focus-visible:outline-2 focus-visible:outline-sky-300 disabled:opacity-40";
const SWITCH = "inline-flex h-7 items-center justify-center gap-1 rounded-md px-2 text-caption font-medium text-white/70 hover:bg-white/10 hover:text-white/90 focus-visible:outline-2 focus-visible:outline-sky-300 disabled:opacity-40";
const ACTION = "inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-3 text-body font-medium btn-raised btn-edged focus-visible:outline-2 focus-visible:outline-sky-300 disabled:opacity-40";

export function SessionDetailsDialog(props: SessionDetailsDialogProps) {
  if (!props.open) return null;
  return <SessionDetailsContent key={`${props.botId}:${props.userId}:${props.sessionId}`} {...props} />;
}

function SessionDetailsContent({ sessionId, botId, userId, onClose }: SessionDetailsDialogProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const panelId = useId();
  const [view, setView] = useState<"context" | "record">("context");
  const [offset, setOffset] = useState(0);
  const { bot } = useBotBySlug(botId);
  const colors = useBotColors();
  const navigateToBot = useNavigateToBot();
  const query = useQuery({
    queryKey: ["session-details", botId, userId, sessionId, offset],
    queryFn: ({ signal }) => fetchSessionDetails(sessionDetailsUrl({ sessionId, botId, userId, offset }), signal),
    staleTime: 0,
  });
  useEffect(() => { scroller.current?.scrollTo({ top: 0 }); }, [view, offset]);
  const data = query.data;
  const { title } = sessionRecordPresentation(data?.session.session_metadata, undefined, data?.session);
  const party = { name: bot?.name ?? botId, avatar: bot?.avatar, avatarRender: bot?.avatar_render, palette: getPalette(colors, bot?.color) };
  const openConversation = (id: string) => {
    const slug = asBotSlug(botId, bot ? [bot] : []);
    if (!slug) return;
    onClose("navigate");
    navigateToBot(slug, { surface: "chat", thread: id });
  };
  return (
    <PopupShell labelledBy={titleId} onClose={() => onClose("dismiss")} presentation="workspace"
      overlayClassName="bg-slate-950/75" panelClassName="!border-sky-200/15 !bg-slate-950 text-white/90">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" onClick={(event) => event.stopPropagation()}>
        <header className="floating-glass-surface shrink-0 border-b border-white/10 px-3 py-2 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <BotChip {...party} size="sm" variant="plain" uppercase={false} className="shrink-0" />
            <h2 id={titleId} className="min-w-0 flex-1 truncate text-body font-semibold text-white/90" title={title}>{title === "Conversation session" ? "Session context" : title}</h2>
            <button type="button" className={`${COMPACT} btn-info`} disabled={!data || query.isError} onClick={() => data && openConversation(data.session.id)}>Open<ArrowRight className="size-3.5" /></button>
            <button type="button" onClick={() => onClose("dismiss")} className={`${COMPACT} !px-1.5`} aria-label="Close session details"><X className="size-4" /></button>
          </div>
          <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
            {data ? <p className="min-w-0 flex-1 truncate text-caption text-white/55" aria-label="Continuity summary">
              {data.continuity ? <><span className={data.continuity.status === "failed" ? "text-amber-200" : "text-sky-200"}>{continuityStatusLabel(data.continuity.status)}</span>{` · ${data.continuity.message_count.toLocaleString()} msgs`}{data.continuity.summary_count > 0 ? ` · ${data.continuity.summary_count} ${data.continuity.summary_count === 1 ? "summary" : "summaries"}` : ""}{` · ~${data.continuity.approx_tokens.toLocaleString()} tok · ${scopeLabel(data.continuity.settings.history_scope)} · `}</> : null}
              <span className="capitalize">{data.session.status}</span>{` · started ${sessionDateLabel(data.session.started_at, true)}`}
            </p> : <span className="flex-1" />}
            <nav aria-label="Session viewer" className="flex shrink-0 gap-0.5 rounded-md bg-slate-950/50 p-0.5">
              <button className={`${SWITCH} ${view === "context" ? "bg-white/10 !text-white" : ""}`} aria-pressed={view === "context"} aria-controls={panelId} onClick={() => setView("context")}>Context</button>
              <button className={`${SWITCH} ${view === "record" ? "bg-white/10 !text-white" : ""}`} aria-pressed={view === "record"} aria-controls={panelId} onClick={() => setView("record")}>Details</button>
            </nav>
          </div>
        </header>
        <div ref={scroller} id={panelId} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4 pt-2 sm:px-5">
          {query.isPending ? <p role="status" className="py-10 text-reading text-white/65">Loading session…</p> : null}
          {query.isError ? <div role="alert" className="space-y-3 py-4"><p>{query.error.message}</p><button className={ACTION} onClick={(event) => busyClick(event, () => query.refetch())}><RotateCcw className="size-4" />Try again</button></div> : null}
          {data && !query.isError ? <div className="mx-auto max-w-3xl">
            {view === "record" ? <SessionRecord data={data} openConversation={openConversation} /> : <section aria-label="Continuity">
              {!data.continuity ? <div className="py-8"><h3 className="text-title font-semibold">No saved context record</h3><p className="mt-2 text-reading leading-relaxed text-white/70">Restored-message details weren’t recorded for this session.</p><p className="mt-2 text-body text-white/65">You can still view its session details or open the conversation.</p></div> : <>
                <SessionContinuityTranscript messages={data.messages} party={party} userId={data.session.user_id} />
                {data.total_count === 0 ? <p className="py-8 text-reading text-white/70">No earlier messages or summaries were selected.</p> : null}
                {data.total_count > 50 ? <nav aria-label="Restored messages" className="mt-3 flex items-center justify-between gap-2 border-t border-white/10 pt-2">
                  <button className={COMPACT} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}><ArrowLeft className="size-4" />Previous</button>
                  <span className="text-caption text-white/55">{offset + 1}–{offset + data.messages.length} / {data.total_count}</span>
                  <button className={COMPACT} disabled={!data.has_more} onClick={() => setOffset(offset + 50)}>Next<ArrowRight className="size-4" /></button>
                </nav> : null}
              </>}
            </section>}
          </div> : null}
        </div>
      </div>
    </PopupShell>
  );
}

function scopeLabel(scope: unknown): string {
  return ({ inline: "Recent messages", summaries: "Carried-forward summaries", "inline+summaries": "Summaries & recent messages", none: "Continuity off" } as Record<string, string>)[String(scope)] ?? "Selected context";
}

function SessionRecord({ data, openConversation }: { data: SessionDetails; openConversation: (id: string) => void }) {
  const { session, continuity } = data;
  const { model, predecessors, successor, resetAt } = sessionRecordPresentation(session.session_metadata, continuity?.model);
  const rows = [
    ["Started", sessionDateLabel(session.started_at)], ["Status", session.status],
    ...(model ? [["Recorded model", model]] : []),
    ...(session.ended_at ? [["Ended", sessionDateLabel(session.ended_at)]] : []),
    ...(session.archived_at ? [["Archived", sessionDateLabel(session.archived_at)]] : []),
    ...(resetAt ? [["Reset", sessionDateLabel(resetAt)]] : []),
    ...(continuity ? [["Context selected", sessionDateLabel(continuity.captured_at)], ["Continuity", scopeLabel(continuity.settings.history_scope)]] : []),
  ];
  return <section aria-label="Session record">
    <div className="overflow-hidden rounded-xl border border-sky-200/20 bg-slate-900/60">
      <h3 className="border-b border-sky-200/[0.12] bg-white/[0.035] px-4 py-4 text-title font-semibold sm:px-5">About this session</h3>
      <dl className="grid gap-px bg-sky-200/[0.12] sm:grid-cols-2">
        {rows.map(([label, value]) => <div key={label} className="min-w-0 bg-slate-900 px-4 py-4 sm:px-5"><dt className="text-body text-white/65">{label}</dt><dd className="mt-1 break-words text-reading [overflow-wrap:anywhere]">{value}</dd></div>)}
      </dl>
    </div>
    {predecessors.length || successor ? <div className="mt-4 rounded-xl border border-sky-200/[0.14] bg-slate-900/60 p-4 sm:p-5"><h4 className="mb-3 text-reading font-semibold text-white/90">Related sessions</h4><div className="flex flex-wrap gap-2">
      {predecessors.map((id, index) => <button key={id} className={ACTION} onClick={() => openConversation(id)}><ArrowLeft className="size-4" />Previous session{index > 0 ? ` ${index + 1}` : ""}</button>)}
      {successor ? <button className={ACTION} onClick={() => openConversation(successor)}>Next session<ArrowRight className="size-4" /></button> : null}
    </div></div> : null}
    <div className="mt-4 space-y-2 rounded-xl border border-sky-200/[0.14] bg-slate-900/40 p-4 text-body leading-relaxed text-white/65 sm:p-5">
      <h4 className="text-reading font-semibold text-white/90">About this record</h4>
      <p>Context references existing messages, not a historical copy. Source text is shown as stored today. Summaries may have been compacted and long messages shortened when restored.</p>
      <p>The recorded model is not a complete historical settings snapshot.</p>
    </div>
    <details className="mt-4 rounded-xl border border-sky-200/[0.14] bg-slate-900/60 px-4 pb-2 sm:px-5">
      <summary className="min-h-11 cursor-pointer rounded-lg py-3 text-body text-white/75 focus-visible:outline-2 focus-visible:outline-sky-300">Technical details</summary>
      <pre className="whitespace-pre-wrap break-words text-body leading-relaxed text-white/70 [overflow-wrap:anywhere]">{JSON.stringify(session, null, 2)}</pre>
    </details>
  </section>;
}
