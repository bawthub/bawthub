import { confirmAction } from "@/lib/ui/confirmAction";
import { requestJson } from "@/lib/apiClient";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { reportStopOutcome, requestTurnStop, selectTurnStopping, useStopRequests } from "@/app/chat/turns/stopTurn";
import { schedulesKey } from "./api";
import { TaskLink } from "@/app/tasks/TaskLink";

// TASK-895: read-only initiative inspector. Writes stay with the agents'
// lease/checkpoint routes. The only control is the existing chat Stop for
// the turn holding the lease; pausing future runs needs a real
// schedule-to-initiative link that doesn't exist yet.

export interface InitiativeEvent {
  id: string;
  kind: string;
  outcome: string | null;
  generation: number;
  turnId: string | null;
  createdAt: string;
}
export interface Initiative {
  taskId: string;
  task: { id: string; shortId: string | null; title: string; status: string };
  mandateVersion: string;
  objective: string;
  acceptanceCriteria: string;
  currentTaskRef: string;
  nextAction: string;
  completedEvidence: unknown[];
  blockers: unknown[];
  operationIds: unknown[];
  pendingCallbacks: unknown[];
  unresolvedUncertainty: string | null;
  generation: number;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  runTurnId: string | null;
  updatedAt: string;
  events: InitiativeEvent[];
  historyTruncated: boolean;
}

async function loadInitiatives(signal: AbortSignal): Promise<Initiative[]> {
  const body = await requestJson<{ initiatives?: Initiative[] }>("/api/tasks/initiatives", { signal }, "Initiatives request failed");
  if (!body.initiatives) throw new Error("Initiatives request failed.");
  return body.initiatives;
}

function itemText(item: unknown): string {
  if (typeof item === "string") return item;
  if (item && typeof item === "object") {
    for (const key of ["summary", "text", "title", "description", "id"]) {
      const value = (item as Record<string, unknown>)[key];
      if (typeof value === "string" && value) return value;
    }
  }
  return JSON.stringify(item);
}

const when = (iso: string | null) => iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";

function ListField({ label, items, empty }: { label: string; items: unknown[]; empty: string }) {
  return <div>
    <dt className="text-caption uppercase tracking-wide text-white/50">{label}</dt>
    <dd className="mt-1 text-body">{items.length
      ? <ul className="list-disc space-y-1 pl-5">{items.slice(0, 20).map((item, i) => <li key={i} className="break-words">{itemText(item)}</li>)}</ul>
      : <span className="text-white/50">{empty}</span>}</dd>
  </div>;
}

function StopCurrentTurn({ initiative }: { initiative: Initiative }) {
  const turnId = initiative.runTurnId;
  const botId = initiative.leaseOwner;
  const stopping = useStopRequests(selectTurnStopping(turnId));
  if (!turnId || !botId) return null;
  const stop = async () => {
    const valid = () => !!initiative.leaseExpiresAt && Date.parse(initiative.leaseExpiresAt) > Date.now();
    if (!valid()) return;
    if (!(await confirmAction({
      title: `Stop ${botId}'s running turn now?`,
      description: "This interrupts the work in progress. It does not pause future runs.",
      confirmLabel: "Stop turn",
    }))) return;
    // The lease may expire while the confirmation is open.
    if (!valid()) return;
    // A user stop from the inspector is the same user action as the chat Stop.
    const outcome = await requestTurnStop({ turnId, botId, source: "chat_stop" });
    reportStopOutcome(outcome, { botId, turnId });
  };
  return <button className="schedule-button schedule-danger" disabled={stopping} onClick={() => void stop()}>{stopping ? "Stopping…" : "Stop current turn"}</button>;
}

function InitiativeCard({ initiative }: { initiative: Initiative }) {
  const [now, setNow] = useState(() => Date.now());
  const expiry = Date.parse(initiative.leaseExpiresAt ?? "");
  const leaseActive = !!initiative.leaseOwner && expiry > now;
  useEffect(() => {
    if (!Number.isFinite(expiry)) return;
    // One UI-clock expiry, never a data fetch or polling interval.
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(expiry - Date.now() + 1, 2_147_483_647)));
    return () => window.clearTimeout(timer);
  }, [expiry]);
  const ref = initiative.task.shortId ?? initiative.taskId;
  return <article className="schedule-inspector @container space-y-4" aria-label={`Initiative ${ref}`}>
    <header className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <TaskLink className="font-medium text-cyan-200 hover:underline" taskRef={ref}>{ref}</TaskLink>
        <span className="ml-2 text-caption text-white/60">{initiative.task.status}</span>
        <p className="mt-1 break-words text-body">{initiative.task.title}</p>
      </div>
      <span className="text-caption text-white/60">{leaseActive ? `Lease held · ${initiative.leaseOwner} until ${when(initiative.leaseExpiresAt)}` : "No active lease"}</span>
    </header>
    <dl className="grid gap-3 @[42rem]:grid-cols-2">
      <div className="@[42rem]:col-span-2"><dt className="text-caption uppercase tracking-wide text-white/50">Objective</dt><dd className="mt-1 whitespace-pre-wrap break-words text-body">{initiative.objective}</dd></div>
      <div><dt className="text-caption uppercase tracking-wide text-white/50">Current task</dt><dd className="mt-1 text-body"><TaskLink className="text-cyan-200 hover:underline" taskRef={initiative.currentTaskRef}>{initiative.currentTaskRef}</TaskLink></dd></div>
      <div><dt className="text-caption uppercase tracking-wide text-white/50">Next action</dt><dd className="mt-1 whitespace-pre-wrap break-words text-body">{initiative.nextAction}</dd></div>
      <ListField label="Last results" items={[...initiative.completedEvidence].reverse()} empty="None recorded yet" />
      <ListField label="Blocked on" items={initiative.blockers} empty="Nothing" />
      <ListField label="One-time callbacks" items={initiative.pendingCallbacks} empty="None pending" />
      <ListField label="Operations" items={initiative.operationIds} empty="None" />
      <div><dt className="text-caption uppercase tracking-wide text-white/50">Guidance revision</dt><dd className="mt-1 text-body">{initiative.mandateVersion} · checkpoint {initiative.generation} · {when(initiative.updatedAt)}</dd></div>
      <div><dt className="text-caption uppercase tracking-wide text-white/50">Why selected</dt><dd className="mt-1 text-body text-white/50">Not tracked yet</dd></div>
      {initiative.unresolvedUncertainty && <div className="@[42rem]:col-span-2"><dt className="text-caption uppercase tracking-wide text-white/50">Open question</dt><dd className="mt-1 whitespace-pre-wrap break-words text-body">{initiative.unresolvedUncertainty}</dd></div>}
      <div className="@[42rem]:col-span-2"><dt className="text-caption uppercase tracking-wide text-white/50">Acceptance</dt><dd className="mt-1 whitespace-pre-wrap break-words text-body">{initiative.acceptanceCriteria}</dd></div>
    </dl>
    <section className="space-y-2" aria-label="Recurring runs">
      <h4 className="text-caption uppercase tracking-wide text-white/50">Recurring runs</h4>
      <p className="text-body text-white/50">No linked schedule. Initiatives aren't tied to schedules yet, so future runs can't be paused from here.</p>
      <div className="flex flex-wrap gap-2"><TaskLink className="schedule-button" taskRef={ref}>Redirect: open task card</TaskLink></div>
    </section>
    {leaseActive && <section className="space-y-2" aria-label="Current run">
      <h4 className="text-caption uppercase tracking-wide text-white/50">Current run</h4>
      <p className="text-caption text-white/60">Stopping interrupts this turn only. It doesn't stop the initiative from running again later.</p>
      <div className="flex flex-wrap gap-2"><StopCurrentTurn initiative={initiative} /></div>
    </section>}
    <details>
      <summary className="min-h-11 cursor-pointer text-caption text-white/70">History ({initiative.events.length}{initiative.historyTruncated ? " latest" : ""})</summary>
      <ol className="mt-2 space-y-1 text-caption text-white/70">{initiative.events.map((e) => <li key={e.id} className="break-words">
        <time dateTime={e.createdAt} className="tabular-nums">{when(e.createdAt)}</time> · {e.kind}{e.outcome ? ` · ${e.outcome}` : ""} · checkpoint {e.generation}
        {e.turnId && <> · <a className="text-cyan-200 hover:underline" href={`/repos?scope=turn&turn=${encodeURIComponent(e.turnId)}`}>changes</a></>}
      </li>)}</ol>
    </details>
  </article>;
}

export function InitiativesView({ user }: { user: string }) {
  // Under schedulesKey so the page's schedule events and app resync refresh it.
  const query = useQuery({ queryKey: [...schedulesKey(user), "initiatives"], queryFn: ({ signal }) => loadInitiatives(signal) });
  return <section className="space-y-3" aria-label="Initiatives">
    <p className="text-caption text-white/60">What each recurring initiative is doing, from its last saved checkpoint. Refreshes with schedule changes, reconnects, and the refresh button.</p>
    {query.isPending && <p role="status">Loading initiatives…</p>}
    {query.error && <p role="alert" className="schedule-error">Cannot load initiatives: {query.error.message}</p>}
    {query.data && !query.error && !query.data.length && <p className="py-6 text-body text-white/60">No initiatives have saved a checkpoint yet.</p>}
    {query.data?.map((initiative) => <InitiativeCard key={initiative.taskId} initiative={initiative} />)}
  </section>;
}
