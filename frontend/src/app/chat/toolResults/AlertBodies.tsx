"use client";

/**
 * Readable bodies for monitors, the notification inbox and notify_user
 * (TASK-2620). Raw stays in the footer via ParsedResultBody.
 */

import React from "react";
import type { ToolResultBodyProps } from "./bodyProps";
import { BotSlug, ParsedResultBody, TEXT, When } from "./ResultBodyParts";
import { Empty, LINE, MUTED, ROW, StatusPill } from "./ControlBodies";
import { humanize } from "./parse";
import { TOOL_DISCLOSURE_TARGET } from "../toolCardSpacing";
import { monitorTone, parseMonitors, parseNotifications, parseNotify, type MonitorRow } from "./alertResults";

/* ─── monitors_* ─────────────────────────────────────── */

function MonitorLine({ row, detail }: { row: MonitorRow; detail: boolean }) {
  return (
    <li className={ROW} data-monitor={row.slug}>
      <div className={LINE}>
        <StatusPill status={row.enabled === false ? "disabled" : row.status ?? "unknown"} tone={monitorTone(row)} />
        {row.asleep && <StatusPill status="asleep" tone="wait" />}
        <span className="min-w-0 font-medium text-white/85">{row.name ?? row.slug}</span>
        {row.critical && <span className="text-amber-200/70">critical</span>}
        {row.mutedUntil && <span className="text-white/50">muted until <When at={row.mutedUntil} /></span>}
        {row.latencyMs != null && row.latencyMs > 0 && <span className="tabular-nums text-white/45">{row.latencyMs} ms</span>}
        {row.group && <span className="ml-auto text-white/40">{row.group}</span>}
      </div>
      {row.reason && <p className="text-caption text-white/65">{row.reason}</p>}
      {detail && (
        <p className={`${MUTED} break-all font-mono`}>
          {[row.slug, row.kind, row.target].filter(Boolean).join(" · ")}
        </p>
      )}
      {detail && row.since && <p className={MUTED}>Since <When at={row.since} /></p>}
    </li>
  );
}

/** TASK-3605: counts by state, problems first as full rows, healthy monitors
 * folded to their names. */
function MonitorList({ rows, detail }: { rows: MonitorRow[]; detail: boolean }) {
  const healthy = rows.filter((row) => monitorTone(row) === "good" && !row.asleep && !row.mutedUntil);
  const problems = rows.filter((row) => !healthy.includes(row));
  const counts = new Map<string, number>();
  for (const row of rows) {
    const state = row.enabled === false ? "disabled" : humanize(row.status ?? "unknown");
    counts.set(state, (counts.get(state) ?? 0) + 1);
  }
  return (
    <div className="min-w-0 space-y-1">
      <p className="flex min-w-0 flex-wrap gap-x-3 text-caption text-white/65" data-monitor-counts="1">
        {[...counts].map(([state, count]) => (
          <span key={state}>{state} <strong className="font-medium tabular-nums text-white/90">{count}</strong></span>
        ))}
      </p>
      {problems.length > 0 && (
        <ul className="min-w-0 space-y-0.5">{problems.map((row) => <MonitorLine key={row.slug} row={row} detail={detail} />)}</ul>
      )}
      {healthy.length > 0 && (
        <details className="group min-w-0" open={problems.length === 0 && healthy.length <= 6} onClick={(event) => event.stopPropagation()}>
          <summary className={`${TOOL_DISCLOSURE_TARGET} flex cursor-pointer list-none items-center gap-1 text-caption text-white/50 hover:text-white/75 [&::-webkit-details-marker]:hidden`}>
            <span aria-hidden className="transition-transform group-open:rotate-90">›</span>{healthy.length} healthy
          </summary>
          <ul className="flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 text-caption text-white/70">
            {healthy.map((row) => <li key={row.slug} data-monitor={row.slug}>{row.name ?? row.slug}</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}

export function MonitorsBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseMonitors}
      notes={(view) => (view.kind === "saved" && !/mute/.test(props.call.name) ? ["Saved; the next check runs on its schedule."] : [])}>
      {(view) => view.kind === "error" ? <p className="text-caption text-rose-100/80">{view.error}</p> : view.kind === "list" ? (
        view.rows.length === 0 ? <Empty>No monitors configured.</Empty> : (
          <MonitorList rows={view.rows} detail={props.expanded} />
        )
      ) : <ul className="min-w-0"><MonitorLine row={view.row} detail /></ul>}
    </ParsedResultBody>
  );
}

/* ─── notifications_list ─────────────────────────────── */

export function NotificationsBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseNotifications}>
      {(view) => view.error ? <p className="text-caption text-rose-100/80">Couldn't list notifications: {view.error}</p>
        : view.rows.length === 0 ? <Empty>No notifications match.</Empty> : (
          <ul className="min-w-0 space-y-0.5">
            {view.rows.map((row, index) => (
              <li key={`${row.at ?? ""}-${index}`} className={ROW} data-notification-kind={row.kind}>
                <div className={LINE}>
                  {row.read === false && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-cyan-300" aria-label="unread" />}
                  {row.bot && <BotSlug slug={row.bot} />}
                  {row.kind && <span className="text-white/50">{humanize(row.kind)}</span>}
                  {row.severity && !/^info$/i.test(row.severity) && <StatusPill status={row.severity} tone={/crit|error|high/i.test(row.severity) ? "bad" : "wait"} />}
                  <span className="ml-auto"><When at={row.at} /></span>
                </div>
                <p className={`${TEXT} font-medium`}>{row.title}</p>
                {row.body && <p className={`${TEXT} text-white/65 ${props.expanded ? "" : "line-clamp-2"}`}>{row.body}</p>}
              </li>
            ))}
          </ul>
        )}
    </ParsedResultBody>
  );
}

/* ─── notify_user ────────────────────────────────────── */

export function NotifyBody(props: ToolResultBodyProps) {
  const { call } = props;
  const parse = React.useCallback((raw: unknown) => parseNotify(raw, call.arguments), [call.arguments]);
  return (
    <ParsedResultBody {...props} parse={parse}>
      {(view) => {
        const [state, ...why] = view.outcome.split(":");
        const reason = why.join(":");
        return (
        <>
          <div className={LINE} role="status">
            <StatusPill status={state} tone={view.sent ? "good" : view.refusal ? "bad" : "wait"} />
            {view.urgency === "high" && <StatusPill status="urgent" tone="wait" />}
            {view.services.map(([service, state]) => (
              <span key={service} className="text-white/50">{humanize(service)}: {state}</span>
            ))}
          </div>
          {(reason || view.detail) && (
            <p className={`text-caption ${view.refusal ? "text-rose-100/80" : "text-white/60"}`}>{[reason ? humanize(reason) : null, view.detail].filter(Boolean).join(": ")}</p>
          )}
          {view.title && <p className={`${TEXT} font-medium`}>{view.title}</p>}
          {view.message && <p className={`${TEXT} whitespace-pre-wrap text-white/75 ${props.expanded ? "" : "line-clamp-3"}`}>{view.message}</p>}
        </>
        );
      }}
    </ParsedResultBody>
  );
}
