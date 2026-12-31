import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { QUEUE_REFRESH } from "./queueRefresh";
import { fmtElapsed } from "@/app/chat/agentDock/FloatingAgentPill";
import { useNow } from "@/lib/useNow";
import { type BotQueue, type BotIssues, type Head, isActive, senderLabel, summarizeIssues, headline } from "./queueView";

/* TASK-1308 C0b: read-only per-bot delivery queue. Refreshes from delivery and
   turn events plus app:resync; only the age labels tick on the client.
   TASK-2484: current work first in plain language; the last day's problems are
   a separate history, with routine skips counted and raw errors expandable. */

interface Snapshot { now: string; queues: BotQueue[] }

const QUEUE_KEY = ["delivery-queues"];

async function readQueues(signal: AbortSignal): Promise<Snapshot> {
  const res = await fetch("/api/chat/proxy/v1/inter-bot-deliveries/queues", failureShownByCaller({ cache: "no-store", signal }));
  if (!res.ok) throw new Error(`Couldn't load the queue (${res.status})`);
  return res.json();
}

const ago = (iso: string | null, now: number) => (iso ? fmtElapsed(now - Date.parse(iso)) : "–");
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const from = (h: Head) => (h.prompt_schedule ? "a scheduled prompt" : h.author_type === "user" ? h.author : senderLabel(h.sender));

function ActiveCard({ q, now, fetchedAt }: { q: BotQueue; now: number; fetchedAt: number }) {
  const botIcon = useBotIcon();
  const head = q.waiting.head;
  const retryAt = head && Date.parse(head.available_at) > now ? head.available_at : null;
  const working = q.in_flight[0];
  return <li className="min-w-0 space-y-2 rounded-xl border border-white/10 bg-white/[0.02] p-4">
    <header className="flex flex-wrap items-center gap-2">
      <h3 className="flex items-center gap-1.5 text-lg font-semibold text-white">{botIcon(q.bot_id)}{q.bot_id}</h3>
      {(q.open_turn || working) && <span className="rounded-full bg-emerald-400/15 px-2 py-0.5 text-body text-emerald-200">Working</span>}
      {q.waiting.count > 0 && <span className="rounded-full bg-cyan-400/15 px-2 py-0.5 text-body text-cyan-200">{q.waiting.count} waiting</span>}
    </header>
    {working
      ? <p className="text-body text-white/80">
          Handling a message from {senderLabel(working.sender)}, started {ago(working.dispatch_started_at, now)} ago
          {working.attempt > 1 ? ` (try ${working.attempt})` : ""}.
          {working.steer_uncertain ? " Not yet confirmed it reached the running turn." : ""}
          {q.in_flight.length > 1 ? ` ${q.in_flight.length - 1} more being delivered.` : ""}
        </p>
      : q.open_turn && <p className="text-body text-white/80">In a turn.</p>}
    {q.waiting.count > 0 && head && <div className="space-y-1">
      <p className="text-body text-white/70">
        Next up, from {from(head)}
        {q.waiting.oldest_age_seconds != null && <>, waiting {fmtElapsed(q.waiting.oldest_age_seconds * 1000 + Math.max(0, now - fetchedAt))}</>}
        {retryAt ? `. ${head.attempt ? "Retrying" : "Due"} at ${clock(retryAt)}` : ""}.
      </p>
      <p className="line-clamp-3 break-words text-base text-white/85">{head.preview}</p>
    </div>}
  </li>;
}

function IssueGroup({ b, now }: { b: BotIssues; now: number }) {
  const botIcon = useBotIcon();
  const unlisted = b.unlisted;
  return <li className="min-w-0 space-y-2 rounded-xl border border-white/10 p-4">
    <h3 className="flex items-center gap-1.5 text-base font-semibold text-white">{botIcon(b.bot_id)}{b.bot_id}</h3>
    {b.shown.length > 0 && <ul className="space-y-2">{b.shown.map((f) =>
      <li key={f.id} className="min-w-0">
        <p className="text-body">
          <span className={f.issue.kind === "problem" ? "font-semibold text-rose-200" : "font-semibold text-amber-200"}>{f.issue.title}</span>
          <span className="text-white/60"> · from {senderLabel(f.sender)}, {ago(f.at, now)} ago</span>
        </p>
        <p className="text-body text-white/70">{f.issue.explain}</p>
        <details className="text-body text-white/50">
          <summary className="cursor-pointer">Details</summary>
          <p className="break-all">{f.status.toLowerCase()} · {f.id} · {f.sender}</p>
          {f.last_error && <p className="break-words">{f.last_error}</p>}
        </details>
      </li>)}</ul>}
    {b.routine > 0 && <p className="text-body text-white/55">{b.routine} routine skip{b.routine === 1 ? "" : "s"} or planned cancellation{b.routine === 1 ? "" : "s"}, nothing to do.</p>}
    {unlisted > 0 && <p className="text-body text-white/55">{unlisted} older {unlisted === 1 ? "entry" : "entries"} not shown here, so not checked.</p>}
  </li>;
}

export default function TasksQueuePage() {
  const client = useQueryClient();
  const botIcon = useBotIcon();
  const query = useQuery({ queryKey: QUEUE_KEY, queryFn: ({ signal }) => readQueues(signal) });
  useLiveRefresh(() => { void client.invalidateQueries({ queryKey: QUEUE_KEY }); },
    QUEUE_REFRESH);
  // Each live event restarts the retries, so on a busy fleet the final error may never come: with
  // nothing to show yet, say what went wrong from the first failed try.
  const failure = query.error ?? (query.isPending ? query.failureReason : null);
  const queues = query.data?.queues ?? [];
  const active = queues.filter(isActive);
  const idle = queues.filter((q) => !isActive(q));
  const issues = queues.map(summarizeIssues).filter((b) => b.total > 0);
  const worth = issues.filter((b) => !b.allRoutine);
  const quiet = issues.filter((b) => b.allRoutine);
  const now = useNow(active.length > 0 || issues.length > 0);
  return <main className="mx-auto min-w-0 max-w-6xl space-y-5 px-4 py-6">
    <header className="space-y-1">
      <h1 className="text-2xl font-semibold text-white">Delivery queue</h1>
      <p className="text-base text-white/70">Messages to agent bots: what's being handled now, what's waiting, and anything that went wrong today.</p>
    </header>
    {query.isPending && !failure && <p role="status" className="text-white/75">Loading the queue…</p>}
    {failure && <p role="status" className="text-white/80">{failure.message}</p>}
    {query.data && <>
      <section aria-label="Now" className="space-y-3">
        <p className="text-lg text-white">{headline(queues)}</p>
        {active.length > 0 && <ul className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr))]">
          {active.map((q) => <ActiveCard key={q.bot_id} q={q} now={now} fetchedAt={query.dataUpdatedAt} />)}
        </ul>}
        {idle.length > 0 && <div className="text-body text-white/60">Idle: {idle.map((q, i) => <span key={q.bot_id}>{i > 0 && ", "}<span className="whitespace-nowrap">{botIcon(q.bot_id)} {q.bot_id}</span></span>)}</div>}
      </section>
      {issues.length > 0 && <section aria-label="Last 24 hours" className="space-y-3">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold text-white">Last 24 hours</h2>
          <p className="text-body text-white/60">Past deliveries that didn't go normally. These are history, not current work.</p>
        </div>
        {worth.length > 0 && <ul className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,320px),1fr))]">
          {worth.map((b) => <IssueGroup key={b.bot_id} b={b} now={now} />)}
        </ul>}
        {quiet.length > 0 && <div className="text-body text-white/55">
          Only routine skips or planned cancellations: {quiet.map((b, i) => <span key={b.bot_id}>{i > 0 && ", "}<span className="whitespace-nowrap">{botIcon(b.bot_id)} {b.bot_id} ({b.routine})</span></span>)}.
        </div>}
      </section>}
    </>}
  </main>;
}
