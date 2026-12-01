"use client";

/**
 * Readable bodies for tool_calls, activity_get and initiative_state
 * (TASK-2620). Raw stays in the footer via ParsedResultBody.
 */

import React from "react";
import type { ToolResultBodyProps } from "./registry";
import { BotSlug, LABEL, ParsedResultBody, TaskIdentity, TEXT, When } from "./ResultBodyParts";
import { Empty, LINE, MUTED, Pairs, ROW, StatusPill } from "./ControlBodies";
import { humanize, plural } from "./parse";
import { duration, parseActivity, parseInitiative, parseToolCalls, type InitiativeView, type TraceCall } from "./traceResults";

const TASK_REF = /^TASK-\d+$/;

/* ─── tool_calls ─────────────────────────────────────── */

function CallLine({ call, expanded }: { call: TraceCall; expanded: boolean }) {
  return (
    <li className={ROW} data-tool-call-id={call.id}>
      <div className={LINE}>
        <span className="min-w-0 break-all font-mono text-white/85">{call.tool}</span>
        {call.error && <StatusPill status="error" tone="bad" />}
        {call.approval && <StatusPill status={call.approval} tone="wait" />}
        {call.durationMs != null && <span className="tabular-nums text-white/45">{duration(call.durationMs)}</span>}
        <span className="ml-auto"><When at={call.at} /></span>
      </div>
      {call.args && <p className={`break-words font-mono text-caption text-white/60 [overflow-wrap:anywhere] ${expanded ? "" : "line-clamp-2"}`}>{call.args}</p>}
    </li>
  );
}

export function ToolCallsBody(props: ToolResultBodyProps) {
  const { expanded } = props;
  return (
    <ParsedResultBody {...props} parse={parseToolCalls}
      notes={(view) => [
        view.kind === "turns" && view.more ? "More calls match; page with `before`." : null,
        view.kind === "turns" && view.partial ? "Turns at the edge of the window may be partial." : null,
      ].filter((note): note is string => !!note)}>
      {(view) => {
        if (view.kind === "not_found") return <Empty>No recorded call matches.</Empty>;
        if (view.kind === "unavailable") {
          return (
            <>
              <p className="text-caption text-rose-100/80">
                {humanize(view.reason)}{view.field && <> in <span className="font-mono">{view.field}</span></>}
              </p>
              {view.accepted.length > 0 && (
                <ul className="min-w-0 list-disc space-y-0.5 pl-4 text-caption text-white/60">
                  {view.accepted.map((hint) => <li key={hint}>{hint}</li>)}
                </ul>
              )}
            </>
          );
        }
        if (view.kind === "one") {
          return (
            <>
              <div className={`${LINE} text-white/50`}>
                {view.bot && <BotSlug slug={view.bot} />}
                {view.turnId && <span className="break-all font-mono">{view.turnId}</span>}
              </div>
              <ul className="min-w-0"><CallLine call={view.call} expanded={expanded} /></ul>
              {view.resultUnavailable && (
                <p className="text-caption text-amber-100/80">Stored result unavailable: {humanize(view.resultUnavailable)}</p>
              )}
              {view.result && (
                <section className="min-w-0 space-y-0.5">
                  <h4 className={LABEL}>Result{view.result.truncated && view.result.totalChars ? ` (first part of ${view.result.totalChars} characters)` : ""}</h4>
                  <pre className={`whitespace-pre-wrap break-words font-mono text-caption text-white/75 [overflow-wrap:anywhere] ${expanded ? "" : "line-clamp-6"}`}>{view.result.text}</pre>
                </section>
              )}
            </>
          );
        }
        const turns = view.turns.filter((turn) => turn.calls.length > 0);
        if (!turns.length) return <Empty>No calls match.</Empty>;
        return turns.map((turn, index) => (
          <section key={`${turn.turnId ?? "turn"}-${index}`} className="min-w-0 space-y-0.5" data-turn-id={turn.turnId}>
            <div className={`${LINE} text-white/50`}>
              {turn.bot && <BotSlug slug={turn.bot} />}
              <span>{plural(turn.calls.length, "call")}</span>
              {turn.turnId && <span className="min-w-0 truncate font-mono text-white/35" title={turn.turnId}>{turn.turnId}</span>}
            </div>
            <ul className="min-w-0 space-y-0.5">{turn.calls.map((call) => <CallLine key={call.id} call={call} expanded={expanded} />)}</ul>
          </section>
        ));
      }}
    </ParsedResultBody>
  );
}

/* ─── activity_get ───────────────────────────────────── */

export function ActivityBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseActivity}
      notes={(view) => (view.more ? [view.total != null ? `Showing ${view.rows.length} of ${view.total}.` : "More events available."] : [])}>
      {(view) => view.rows.length === 0 ? <Empty>No activity recorded.</Empty> : (
        <ul className="min-w-0 space-y-0.5">
          {view.rows.map((row) => (
            <li key={row.id} className={ROW} data-activity-id={row.id}>
              <div className={LINE}>
                <span className="font-medium text-white/85">{row.label}</span>
                {row.detail && <span className="min-w-0 text-white/65">{row.detail}</span>}
                <span className="ml-auto"><When at={row.at} /></span>
              </div>
              <div className={`${LINE} text-white/50`}>
                {row.actor && (row.actorIsBot ? <BotSlug slug={row.actor} /> : <span>{row.actor}</span>)}
                {row.task && TASK_REF.test(row.task) && <TaskIdentity shortId={row.task} />}
                {row.taskTitle && <span className="min-w-0 truncate">{row.taskTitle}</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </ParsedResultBody>
  );
}

/* ─── initiative_state ───────────────────────────────── */

function Items({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <section className="min-w-0 space-y-0.5">
      <h4 className={LABEL}>{title}</h4>
      <ul className="min-w-0 list-disc space-y-0.5 pl-4 text-caption text-white/75">
        {items.map((item, index) => <li key={index} className="break-words [overflow-wrap:anywhere]">{item}</li>)}
      </ul>
    </section>
  );
}

function Pause({ view }: { view: Pick<InitiativeView, "hold" | "defer"> }) {
  if (!view.hold && !view.defer) return null;
  return (
    <div className={`${LINE} text-white/60`} data-initiative-paused="1">
      {view.hold && (
        <>
          <StatusPill status="held" tone="bad" />
          {view.hold.by && <><span>by</span><BotSlug slug={view.hold.by} /></>}
          {view.hold.at && <When at={view.hold.at} />}
          {view.hold.reason && <span className="min-w-0 text-white/75">{view.hold.reason}</span>}
        </>
      )}
      {view.defer && (
        <>
          <StatusPill status={`deferred: ${view.defer.reason}`} tone="wait" />
          {view.defer.until && <><span>until</span><When at={view.defer.until} /></>}
          {view.defer.ref && <span className="break-all font-mono text-white/50">{view.defer.ref}</span>}
        </>
      )}
    </div>
  );
}

export function InitiativeBody(props: ToolResultBodyProps) {
  const { call } = props;
  const parse = React.useCallback((raw: unknown) => parseInitiative(raw, call.arguments), [call.arguments]);
  return (
    <ParsedResultBody {...props} parse={parse}>
      {(view) => view.error ? (
        <>
          <p className="text-caption text-rose-100/80">{view.error}</p>
          <Pause view={view} />
        </>
      ) : (
        <>
          <div className={LINE} role="status">
            <StatusPill status={view.action} tone="good" />
            {view.taskRef && TASK_REF.test(view.taskRef) && <TaskIdentity shortId={view.taskRef} />}
            {view.generation != null && <span className="tabular-nums text-white/50">generation {view.generation}</span>}
          </div>
          <Pause view={view} />
          {view.objective && <p className={`${TEXT} font-medium`}>{view.objective}</p>}
          <Pairs pairs={[
            ...(view.nextAction ? [[view.hold || view.defer ? "Next (paused)" : "Next", view.nextAction] as [string, string]] : []),
            ...(view.acceptance ? [["Done when", view.acceptance] as [string, string]] : []),
            ...(view.uncertainty ? [["Unsure", view.uncertainty] as [string, string]] : []),
          ]} />
          {view.leaseOwner && (
            <div className={`${LINE} text-white/50`}>
              <span>Lease held by</span><BotSlug slug={view.leaseOwner} />
              {view.leaseExpiresAt && <><span>until</span><When at={view.leaseExpiresAt} /></>}
              {view.leaseIssued && <span className="text-white/40">(token issued)</span>}
            </div>
          )}
          <Items title="Evidence" items={view.evidence} />
          <Items title="Blockers" items={view.blockers} />
          <Items title="Waiting on" items={view.callbacks} />
          {!view.objective && !view.nextAction && <p className={MUTED}>No snapshot recorded yet.</p>}
        </>
      )}
    </ParsedResultBody>
  );
}
