"use client";

/**
 * Readable bodies for deliveries list/get, wake-ups, the ops catalog, ops
 * approvals and self_house (TASK-2620). Rows of the actual things; Raw stays
 * in the footer via ParsedResultBody.
 */

import React from "react";
import { dayAndTimeHere } from "@/lib/comingUp";
import type { ToolResultBodyProps } from "./bodyProps";
import { BAD, BotSlug, GOOD, LABEL, ParsedResultBody, PILL, TaskIdentity, TEXT, WAIT, When } from "./ResultBodyParts";
import { humanize, plural } from "./parse";
import {
  deliveryTone, houseOutcome, houseTone, parseApprovals, parseDeliveryGet, parseDeliveryList, parseHouse, parseOperations, parseQuiesceAck, parseWakeup, quiesceTone, runLabel,
  type ApprovalRow, type DeliveryRow, type HouseRow, type OperationRow, type WakeupRow,
} from "./controlResults";
import { ForYouMark } from "./WakeupAudience";
import { playgroundFacts } from "../playgroundCard";
import { FieldPairs } from "./ReadableFields";
import { useToolFullView } from "../toolFullView";

export const TONES = { good: GOOD, bad: BAD, wait: WAIT } as const;
export const ROW = "min-w-0 space-y-0.5 rounded px-1.5 py-1 odd:bg-white/[0.03]";
export const LINE = "flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption";
export const MUTED = "text-caption text-white/50";

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className={`${TEXT} text-white/60`}>{children}</p>;
}

export function StatusPill({ status, tone }: { status: string; tone: keyof typeof TONES }) {
  return <span className={`${PILL} ${TONES[tone]}`}>{humanize(status)}</span>;
}

function riskTone(risk?: string): keyof typeof TONES {
  return /high|critical/i.test(risk ?? "") ? "bad" : /medium/i.test(risk ?? "") ? "wait" : "good";
}

export function Pairs({ pairs }: { pairs: [string, string][] }) {
  if (pairs.length === 0) return null;
  return (
    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-caption">
      {pairs.map(([key, value]) => (
        <React.Fragment key={key}>
          <dt className="text-white/45">{key}</dt>
          <dd className="min-w-0 break-words font-mono text-white/75 [overflow-wrap:anywhere]">{value}</dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

/* ─── Deliveries ─────────────────────────────────────── */

function DeliveryLine({ row, expanded }: { row: DeliveryRow; expanded: boolean }) {
  return (
    <li className={ROW} data-delivery-id={row.id}>
      <div className={LINE}>
        {row.sender && <BotSlug slug={row.sender} />}
        <span className="text-white/40" aria-label="to">→</span>
        {row.target && <BotSlug slug={row.target} />}
        <StatusPill status={row.status} tone={deliveryTone(row.status)} />
        {row.taskId && <TaskIdentity shortId={row.taskId} />}
        {row.attempts && !row.attempts.startsWith("1/") && <span className="text-white/45">try {row.attempts}</span>}
        <span className="ml-auto"><When at={row.at} /></span>
      </div>
      {row.preview && <p className={`${TEXT} whitespace-pre-wrap ${expanded ? "" : "line-clamp-2"}`}>{row.preview}</p>}
      {row.error && <p className="text-caption text-rose-100/80">{row.error}</p>}
    </li>
  );
}

export function DeliveryListBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseDeliveryList}
      notes={(view) => (view.total != null && view.total > view.rows.length ? [`Showing ${view.rows.length} of ${view.total}.`] : [])}>
      {(view) => view.rows.length === 0 ? <Empty>No deliveries match.</Empty> : (
        <ul className="min-w-0 space-y-0.5">{view.rows.map((row) => <DeliveryLine key={row.id} row={row} expanded={props.expanded} />)}</ul>
      )}
    </ParsedResultBody>
  );
}

export function DeliveryGetBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseDeliveryGet} notes={(row) => (row.kind ? [humanize(row.kind)] : [])}>
      {(row) => <ul className="min-w-0"><DeliveryLine row={row} expanded={props.expanded} /></ul>}
    </ParsedResultBody>
  );
}

/* ─── Wake-ups ───────────────────────────────────────── */

function WakeupLine({ row }: { row: WakeupRow }) {
  const full = useToolFullView();
  const tone = /cancel|fail/i.test(row.lifecycle ?? "") ? "bad" : /active|scheduled/i.test(row.lifecycle ?? "") ? "wait" : "good";
  return (
    <li className={ROW} data-wakeup-id={row.id}>
      <div className={LINE}>
        {row.bot && <BotSlug slug={row.bot} />}
        {row.forUser && <ForYouMark />}
        {row.ring && <span className={`${PILL} ${WAIT}`}>Phone call</span>}
        {row.lifecycle && <StatusPill status={row.lifecycle} tone={tone} />}
        {row.taskId && <TaskIdentity shortId={row.taskId} />}
        {row.repeat && <span className="text-white/45">{row.repeat}</span>}
        <span className="ml-auto"><When at={row.at} text={row.at && dayAndTimeHere(row.at)} /></span>
      </div>
      <p className={`${TEXT} ${full ? "" : "line-clamp-2"}`}>{row.label}</p>
    </li>
  );
}

export function WakeupBody(props: ToolResultBodyProps) {
  const { call } = props;
  const parse = React.useCallback((raw: unknown) => parseWakeup(raw, call.arguments), [call.arguments]);
  return (
    <ParsedResultBody {...props} parse={parse}>
      {(view) => view.rows.length === 0 ? <Empty>No wake-ups scheduled.</Empty> : (
        <ul className="min-w-0 space-y-0.5">{view.rows.map((row) => <WakeupLine key={row.id} row={row} />)}</ul>
      )}
    </ParsedResultBody>
  );
}

/* ─── Ops catalog ────────────────────────────────────── */

function OperationLine({ row, detail, expanded }: { row: OperationRow; detail: boolean; expanded: boolean }) {
  return (
    <li className={ROW} data-operation={row.slug}>
      <div className={LINE}>
        <span className="min-w-0 break-all font-mono text-white/85">{row.slug}</span>
        {row.risk && <StatusPill status={`${row.risk} risk`} tone={riskTone(row.risk)} />}
        {row.enabled === false && <StatusPill status="disabled" tone="bad" />}
        {row.category && <span className="text-white/45">{row.category}</span>}
      </div>
      {row.title && <p className={`${TEXT} font-medium`}>{row.title}</p>}
      {row.summary && <p className={`${TEXT} text-white/65 ${detail || expanded ? "" : "line-clamp-2"}`}>{row.summary}</p>}
      {detail && row.args.length > 0 && (
        <section className="min-w-0 space-y-0.5 pt-1">
          <h4 className={LABEL}>Arguments</h4>
          <ul className="min-w-0 space-y-0.5 text-caption">
            {row.args.map((arg) => (
              <li key={arg.name} className="min-w-0 break-words [overflow-wrap:anywhere]">
                <span className="font-mono text-white/80">{arg.name}</span>
                {arg.required && <span className="text-amber-200/80"> required</span>}
                {arg.description && <span className="text-white/55"> · {arg.description}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </li>
  );
}

export function OperationsBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseOperations}
      notes={(view) => (view.single && view.rows[0]?.timeoutSeconds ? [`Times out after ${view.rows[0].timeoutSeconds}s.`] : [])}>
      {(view) => view.rows.length === 0 ? <Empty>No operations.</Empty> : (
        <ul className="min-w-0 space-y-0.5">
          {view.rows.map((row) => <OperationLine key={row.slug} row={row} detail={view.single} expanded={props.expanded} />)}
        </ul>
      )}
    </ParsedResultBody>
  );
}

/* ─── Ops approvals ──────────────────────────────────── */

function ApprovalLine({ row }: { row: ApprovalRow }) {
  const status = row.status ?? "pending";
  const tone = /approv/i.test(status) ? "good" : /deni|reject|withdr|expir/i.test(status) ? "bad" : "wait";
  return (
    <li className={ROW} data-approval-id={row.id}>
      <div className={LINE}>
        {row.operation && <span className="min-w-0 break-all font-mono text-white/85">{row.operation}</span>}
        <StatusPill status={status} tone={tone} />
        {row.awaitingAdmission && <StatusPill status="awaiting admission" tone="wait" />}
        {runLabel(row.executionState) && (
          <StatusPill status={runLabel(row.executionState)!} tone={/fail/i.test(row.executionState!) ? "bad" : /succe/i.test(row.executionState!) ? "good" : "wait"} />
        )}
        {row.risk && <StatusPill status={`${row.risk} risk`} tone={riskTone(row.risk)} />}
        <span className="ml-auto"><When at={row.at} /></span>
      </div>
      {row.notice && <p className="text-caption text-amber-100/80">{row.notice}</p>}
      {row.title && <p className={TEXT}>{row.title}</p>}
      <div className={`${LINE} text-white/50`}>
        {row.requestedBy && <><span>asked by</span><BotSlug slug={row.requestedBy} /></>}
        {row.resolvedBy && <><span>resolved by</span><BotSlug slug={row.resolvedBy} /></>}
      </div>
      {row.reason && <p className="text-caption text-white/65">{row.reason}</p>}
      <Pairs pairs={row.args} />
    </li>
  );
}

export function ApprovalsBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseApprovals}>
      {(view) => view.refusal ? <p className="text-caption text-rose-100/80">{view.refusal}</p>
        : view.rows.length === 0 ? <Empty>No pending approvals.</Empty> : (
          <>
            {!view.single && <p className={MUTED}>{plural(view.rows.length, "approval")} waiting</p>}
            <ul className="min-w-0 space-y-0.5">{view.rows.map((row) => <ApprovalLine key={row.id} row={row} />)}</ul>
          </>
        )}
    </ParsedResultBody>
  );
}

/* ─── ops_quiesce_ack ────────────────────────────────── */

export function QuiesceAckBody(props: ToolResultBodyProps) {
  const { call } = props;
  const parse = React.useCallback((raw: unknown) => parseQuiesceAck(raw, call.arguments), [call.arguments]);
  return (
    <ParsedResultBody {...props} parse={parse}>
      {(view) => (
        <>
          <div className={LINE} role="status">
            {view.status && <StatusPill status={view.status} tone={quiesceTone(view.status)} />}
            <span className={view.recorded ? "text-white/60" : "text-rose-100/80"}>
              {view.recorded ? (view.gateId ? `Recorded on gate ${view.gateId}` : "Recorded") : "Not recorded"}
            </span>
          </div>
          {view.note && <p className={`${TEXT} whitespace-pre-wrap`}>{view.note}</p>}
        </>
      )}
    </ParsedResultBody>
  );
}

/* ─── self_house ─────────────────────────────────────── */

function PreviewLink({ host }: { host: string }) {
  return (
    <a href={host} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}
      className="break-all text-caption text-cyan-200/80 hover:underline">{host}</a>
  );
}

function HouseLine({ row, expanded }: { row: HouseRow; expanded: boolean }) {
  const preview = row.preview && row.preview !== "unknown" ? row.preview : undefined;
  return (
    <li className={ROW} data-house={row.house}>
      <div className={LINE}>
        <span className="font-mono text-white/85">{row.house}</span>
        <StatusPill status={row.status} tone={houseTone(row.status)} />
        {row.tenants.map((tenant) => (
          <span key={tenant.bot} className="inline-flex items-center gap-1">
            {tenant.bot === "(private)" ? <span className="text-white/50">private tenant</span> : <BotSlug slug={tenant.bot} />}
            {tenant.pinned && <span className="text-white/40">pinned</span>}
          </span>
        ))}
        {row.harness && <span className="ml-auto text-white/40">{row.harness}</span>}
      </div>
      {preview && (preview.branch || preview.task || preview.commit) && (
        <div className={`${LINE} text-white/55`}>
          {preview.up === false && <StatusPill status="preview down" tone="bad" />}
          {preview.task && /^TASK-\d+$/.test(preview.task) && <TaskIdentity shortId={preview.task} />}
          {preview.branch && <span className="min-w-0 break-all font-mono">{preview.branch}</span>}
          {preview.commit && <span className="font-mono text-white/40">{preview.commit.slice(0, 8)}</span>}
        </div>
      )}
      {row.preview === "unknown" && <p className={MUTED}>Preview state unknown</p>}
      {expanded && row.previewHost && <PreviewLink host={row.previewHost} />}
    </li>
  );
}

export function HouseBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseHouse}>
      {(view) => {
        if (view.kind === "refused") {
          return <p className="text-caption text-rose-100/80">{view.message ?? humanize(view.code)}{view.house && <> ({view.house})</>}</p>;
        }
        if (view.kind === "list") {
          return (
            <>
              <div className={LINE} role="status">
                {view.you.bot && <BotSlug slug={view.you.bot} />}
                <span className="text-white/50">{view.you.house ? "is in house" : "is on"}</span>
                <span className="font-mono text-white/85">{view.you.house ?? "shared dev"}</span>
                {view.you.pinned && <span className="text-white/40">pinned</span>}
                {view.you.eligible === false && <StatusPill status="not eligible" tone="wait" />}
              </div>
              {view.you.reason && <p className={MUTED}>{view.you.reason}</p>}
              {view.poolConfigured === false ? <Empty>No house pool is configured.</Empty>
                : view.houses.length === 0 ? <Empty>No houses.</Empty> : (
                  <ul className="min-w-0 space-y-0.5">{view.houses.map((row) => <HouseLine key={row.house} row={row} expanded={props.expanded} />)}</ul>
                )}
            </>
          );
        }
        const outcome = houseOutcome(view);
        return (
          <>
            <div className={LINE} role="status">
              {view.bot && <BotSlug slug={view.bot} />}
              <span className="text-white/50">{view.house ? "is in house" : "is on"}</span>
              <span className="font-mono text-white/85">{view.house ?? "shared dev"}</span>
              {outcome && <StatusPill status={outcome} tone={outcome === "unchanged" ? "wait" : "good"} />}
            </div>
            {view.vacated && <p className={MUTED}>Left house {view.vacated}</p>}
            {view.effective && <p className={MUTED}>Takes effect {view.effective}</p>}
            {view.previewHost && <PreviewLink host={view.previewHost} />}
          </>
        );
      }}
    </ParsedResultBody>
  );
}

/** TASK-3605: the artifact card below the tool card shows the artifact, so the
 * body keeps only what that card doesn't: revision and read state. */
export function PlaygroundSendBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={playgroundFacts}>
      {(facts) => facts.length ? <FieldPairs pairs={facts} /> : <Empty>Sent to Playground; shown below.</Empty>}
    </ParsedResultBody>
  );
}
