import { confirmAction } from "@/lib/ui/confirmAction";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, ExternalLink, MessageSquare, RefreshCw } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { runConversationUrl, runSelectedBot, scheduleMutation, schedulesKey, type PromptSchedule, type ScheduleRun } from "./api";
import { RoutingBotLabel } from "@/app/tools/routing/RoutingBotLabel";
import { useScheduleRuns } from "./useSchedules";
import { exactTime } from "./timing";
import { runTurnUrl, type LoggedRun } from "./operations";

export function StateBadge({ state }: { state: string }) { return <span className="schedule-state" data-state={state}>{state.replaceAll("_", " ")}</span>; }

function RunRow({ run, schedule, user, showSchedule, onSelect }: { run: ScheduleRun; schedule: PromptSchedule; user: string; showSchedule?: boolean; onSelect?: (schedule: PromptSchedule) => void }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const bot = runSelectedBot(schedule, run);
  const conversation = runConversationUrl(bot, run);
  const turn = runTurnUrl(bot, run);
  async function cancel() {
    if (lock.current || !(await confirmAction({
      title: "Cancel this queued run?",
      description: "Work that is already running continues.",
      confirmLabel: "Cancel run", cancelLabel: "Keep it",
    })) || lock.current) return;
    lock.current = true; setBusy(true); setError(null);
    try {
      await scheduleMutation(user, `/${encodeURIComponent(schedule.id)}/runs/${encodeURIComponent(run.id)}/cancel`);
      void client.invalidateQueries({ queryKey: schedulesKey(user) });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { lock.current = false; setBusy(false); }
  }
  return <div className="schedule-log-entry" data-expanded={open}>
    <div className="schedule-log-row">
      <button className="schedule-log-toggle" aria-expanded={open} aria-controls={`run-${run.id}`} onClick={() => setOpen(!open)}>
        <ChevronDown size={14} className={open ? "rotate-180" : ""} />
        <span className="min-w-0"><time className="block tabular-nums" dateTime={run.scheduled_for} title={exactTime(run.scheduled_for)}>{new Date(run.scheduled_for).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time><span className="block truncate text-caption text-white/60">{showSchedule ? schedule.name : run.actual_model || bot}</span></span>
        <StateBadge state={run.state} />
      </button>
      <div className="flex shrink-0">
        {turn && <Link className="schedule-icon-link" to={turn} title="Inspect turn" aria-label={`Inspect turn for ${schedule.name}`}><ExternalLink size={16} /></Link>}
        {conversation && <Link className="schedule-icon-link" to={conversation} title="Open conversation" aria-label={`Open conversation for ${schedule.name}`}><MessageSquare size={16} /></Link>}
      </div>
    </div>
    {open && <div id={`run-${run.id}`} className="schedule-log-detail space-y-3">
      {showSchedule && <button className="text-cyan-200 underline min-h-11" onClick={() => onSelect?.(schedule)}>View {schedule.name} · all runs</button>}
      {run.state === "unknown" && <p className="text-amber-200">Outcome unknown. Inspect the turn before retrying; execution may have been accepted.</p>}
      {run.state === "queued" && <p className="text-white/60">Waiting for execution. Queued does not mean succeeded.</p>}
      <div className="flex flex-wrap items-center gap-2 text-body text-white/60"><span>Recipient</span>{bot ? <RoutingBotLabel botId={bot} /> : <span>Not selected yet</span>}</div>
      <dl className="grid gap-2 sm:grid-cols-2 text-body">
        {[["Scheduled for", exactTime(run.scheduled_for, schedule.timing.timezone)], ["Created", exactTime(run.created_at)], ["Started", exactTime(run.started_at)], ["Finished", exactTime(run.finished_at)], ["Elapsed (includes queue wait)", run.duration_ms == null ? "—" : `${(run.duration_ms / 1000).toFixed(1)} seconds`], ["Actual model", run.actual_model || "Not reported"], ["Delivery", run.delivery_id || "Not enqueued"], ["Turn", run.turn_id || "No turn"], ["Session", run.session_id || "No conversation"]].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-white/50">{label}</dt><dd className="break-words">{value}</dd></div>)}
      </dl>
      {run.error && <div className="schedule-error">{run.error}</div>}
      <details><summary className="cursor-pointer py-2 text-body text-white/70">Immutable request snapshot</summary><pre className="whitespace-pre-wrap break-words font-mono text-caption max-h-96 overflow-y-auto">{JSON.stringify(run.snapshot, null, 2)}</pre></details>
      <div className="flex flex-wrap gap-2">
        {turn && <Link className="schedule-button" to={turn}>Inspect turn</Link>}
        {conversation && <Link className="schedule-button" to={conversation}>Open conversation</Link>}
        {["pending", "queued"].includes(run.state) && <button className="schedule-button schedule-danger" disabled={busy} onClick={() => void cancel()}>{busy ? "Cancelling…" : "Cancel queued run"}</button>}
      </div>
      {error && <div role="alert" className="schedule-error">{error}</div>}
    </div>}
  </div>;
}
export function RunLog({ rows, user, showSchedule = false, onSelect }: { rows: LoggedRun[]; user: string; showSchedule?: boolean; onSelect?: (schedule: PromptSchedule) => void }) {
  return <div className="schedule-log" aria-label="Execution log">{rows.map(({ run, schedule }) => <RunRow key={run.id} run={run} schedule={schedule} user={user} showSchedule={showSchedule} onSelect={onSelect} />)}</div>;
}
export default function RunHistory({ user, schedule }: { user: string; schedule: PromptSchedule }) {
  const [offset, setOffset] = useState(0);
  const query = useScheduleRuns(user, schedule.id, offset);
  return <section className="space-y-2" aria-label={`Run history for ${schedule.name}`}>
    <div className="flex items-center gap-2"><h3 className="font-semibold flex-1">Run log <span className="text-white/50 font-normal">· {query.data?.total_count ?? "…"}</span></h3><button className="schedule-button" aria-label="Refresh run log" disabled={query.isFetching} onClick={() => void query.refetch()}><RefreshCw size={15} className={query.isFetching ? "animate-spin" : ""} /></button></div>
    {query.isLoading && <p role="status">Loading run log…</p>}
    {query.error && <div role="alert" className="schedule-error">{query.error.message}</div>}
    {query.data && !query.error && !query.data.runs.length && <p className="py-4 text-body text-white/60">No runs yet. Saving does not immediately send the prompt.</p>}
    <RunLog rows={(query.data?.runs ?? []).map((run) => ({ run, schedule }))} user={user} />
    {query.data && (offset > 0 || query.data.total_count > 20) && <div className="flex flex-wrap items-center gap-3">
      <button className="schedule-button" disabled={offset === 0 || query.isFetching} onClick={() => setOffset(Math.max(0, offset - 20))}>Previous</button>
      <span className="text-body text-white/60">{offset + 1}–{offset + query.data.runs.length} of {query.data.total_count}</span>
      <button className="schedule-button" disabled={offset + 20 >= query.data.total_count || query.isFetching} onClick={() => setOffset(offset + 20)}>Next</button>
    </div>}
  </section>;
}
