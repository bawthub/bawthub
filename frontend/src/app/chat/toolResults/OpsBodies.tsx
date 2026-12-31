"use client";

/**
 * Readable bodies for bots_send_message, ops_run and ops_job_status
 * (TASK-1556).
 */

import React from "react";
import type { ToolResultBodyProps } from "./bodyProps";
import { BAD, BotSlug, GOOD, LABEL, ParsedResultBody, PILL, TaskIdentity, TEXT, WAIT, When } from "./ResultBodyParts";
import { rawText, ToolBodyFooter, ToolNotes, ToolResultFrame, useParsedToolResult } from "./ToolResultParts";
import { PaneLabel } from "../toolBodies/ToolBodyLayout";
import GenericToolResultBody from "../GenericToolResultBody";
import { useChatPaneBot } from "../chatPaneBot";
import { FieldPairs, fieldLabel } from "./ReadableFields";
import { TOOL_DISCLOSURE_TARGET } from "../toolCardSpacing";
import { deliveryLabel, logExcerpt, opsFailed, parseDelivery, parseOpsJob, type DeliveryView, type OpsJobView } from "./opsResults";
import { humanize, toolArgs } from "./parse";
import OutgoingMessage from "./OutgoingMessage";
import { formatSeconds } from "@/lib/format";
import { useShowAll } from "../toolFullView";

export function DeliveryResultView({ view, expanded }: { view: DeliveryView; expanded: boolean }) {
  const delivered = !view.duplicate && /^delivered$/i.test(view.status);
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1" role="status">
        <span className="text-caption text-white/50">To</span>
        {view.target ? <BotSlug slug={view.target} /> : <span className="text-caption text-white/50">several bots</span>}
        <span className={`${PILL} ${view.error ? BAD : delivered ? GOOD : WAIT}`}
          title={view.duplicate ? `Existing delivery: ${humanize(view.status)}` : undefined}>{deliveryLabel(view)}</span>
        {view.taskId && <TaskIdentity shortId={view.taskId} />}
      </div>
      {view.error && <p className="text-caption text-rose-100/80">{view.error}</p>}
      {view.reply && (
        <section className="min-w-0 space-y-0.5">
          <h4 className={LABEL}>Reply</h4>
          <p className={`${TEXT} whitespace-pre-wrap ${expanded ? "" : "line-clamp-4"}`}>{view.reply}</p>
        </section>
      )}
    </>
  );
}

function deliveryNotes(view: DeliveryView): string[] {
  return [
    view.duplicate ? "Already sent with this key; nothing new was queued." : null,
    view.warning ?? null,
    view.replyMode === "waited" ? "The sender waited for the reply." : null,
    view.idempotencyKey ? `Key: ${view.idempotencyKey}` : null,
  ].filter((note): note is string => !!note);
}

export function OpsJobResultView({ job }: { job: OpsJobView; expanded?: boolean }) {
  const failed = opsFailed(job);
  const tone = failed ? BAD : job.terminal ? GOOD : WAIT;
  const { all: fullLog, fixed, toggle } = useShowAll();
  const excerpt = job.outputTail ? logExcerpt(job.outputTail) : "";
  const state = job.cancelOutcome ? humanize(job.cancelOutcome) : humanize(job.state);
  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1" role="status">
        <span className="min-w-0 break-all font-mono text-caption text-white/85">{job.operation}</span>
        <span className={`${PILL} ${job.cancelOutcome ? WAIT : tone}`}>{state}</span>
        {job.exitCode != null && job.exitCode !== 0 && <span className="text-caption text-rose-200/80">exit {job.exitCode}</span>}
        {job.durationSeconds != null && <span className="text-caption tabular-nums text-white/50">{formatSeconds(job.durationSeconds)}</span>}
        {job.callerBot && <span className="flex items-center gap-1 text-caption text-white/50">by <BotSlug slug={job.callerBot} /></span>}
        <span className="text-caption text-white/50"><When at={job.finishedAt ?? job.submittedAt} /></span>
      </div>
      {job.steps.length > 0 ? (
        <ul className="flex min-w-0 flex-wrap gap-1" aria-label="Steps">
          {job.steps.map((step) => (
            <li key={step.name} className={`${PILL} ${step.ok ? GOOD : BAD}`}>{step.name}{step.ok ? "" : ` · ${step.result}`}</li>
          ))}
        </ul>
      ) : job.error && <p className="text-caption text-rose-100/80">{job.error}</p>}
      {job.args.length > 0 && <FieldPairs pairs={job.args.map(([key, value]) => [fieldLabel(key), value])} />}
      {job.outputTail && (
        <section className="min-w-0 space-y-0.5">
          <h4 className={LABEL}>{fullLog ? "Output" : "Output excerpt"}</h4>
          <pre className={`min-w-0 whitespace-pre-wrap break-words rounded bg-black/30 px-1.5 py-1 font-mono text-caption leading-[1.4] text-white/70 [overflow-wrap:anywhere] ${fullLog && !fixed ? "max-h-[60vh] overflow-y-auto" : ""}`}>
            {fullLog ? job.outputTail : excerpt}
          </pre>
          {!fixed && excerpt !== job.outputTail.trim() && (
            <button
              type="button"
              onClick={(event) => { event.stopPropagation(); toggle(); }}
              className={`${TOOL_DISCLOSURE_TARGET} rounded px-1 text-caption text-cyan-300/80 hover:text-cyan-200`}
            >
              {fullLog ? "Show excerpt" : `Show full output (${job.outputTail.length.toLocaleString()} characters)`}
            </button>
          )}
        </section>
      )}
    </>
  );
}

function opsNotes(job: OpsJobView): string[] {
  return [
    job.terminal ? null : "Still running; check again with ops_job_status.",
    `Job ${job.jobId.slice(0, 8)}`,
  ].filter((note): note is string => !!note);
}

export function DeliveryBody(props: ToolResultBodyProps) {
  const { call, expanded } = props;
  const args = call.arguments;
  const request = toolArgs(args);
  const paneBot = useChatPaneBot();
  const parse = React.useCallback((raw: unknown) => parseDelivery(raw, args), [args]);
  const { value, loading, raw } = useParsedToolResult(call, parse);
  const sender = typeof request.sender_bot_id === "string" && request.sender_bot_id ? request.sender_bot_id : paneBot;
  const target = typeof request.target_bot_id === "string" ? request.target_bot_id : value?.target;
  const targets = Array.isArray(request.targets) ? request.targets.filter((v): v is string => typeof v === "string") : [];
  return (
    <ToolResultFrame data-bot-send="1">
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-caption text-white/60">
        {sender && <><span>From</span><BotSlug slug={sender} /></>}
        <span>To</span>
        {target ? <BotSlug slug={target} /> : targets.length > 0 ? targets.map((slug) => <BotSlug key={slug} slug={slug} />) : <span>selected bots (see Request)</span>}
      </div>
      <OutgoingMessage message={typeof request.message === "string" ? request.message : undefined} />
      <section className="min-w-0 space-y-1 border-t border-white/[0.06] pt-1" data-delivery-receipt="1">
        <PaneLabel title="Delivery receipt" />
        {call.status === "completed" && value ? <>
          <DeliveryResultView view={value} expanded={expanded} />
          <ToolNotes notes={deliveryNotes(value)} />
        </> : loading ? <p aria-busy="true" className={TEXT}>Loading the complete delivery receipt…</p>
          : raw != null ? <GenericToolResultBody value={raw} text={rawText(raw)} structured={false} expanded={expanded} wide={false} />
            : <p className={`${TEXT} text-white/60`}>{call.status === "pending" ? "No delivery receipt yet" : "No delivery receipt recorded"}</p>}
      </section>
      <ToolBodyFooter args={args} requestShown result={raw} expanded={expanded} />
    </ToolResultFrame>
  );
}

export function OpsJobBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseOpsJob} notes={opsNotes}>
      {(job) => <OpsJobResultView job={job} expanded={props.expanded} />}
    </ParsedResultBody>
  );
}
