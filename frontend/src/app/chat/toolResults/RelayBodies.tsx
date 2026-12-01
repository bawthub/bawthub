"use client";

/**
 * Readable bodies for bots_route_message, self_fwd and agent_context_compact
 * (TASK-2620). Raw stays in the footer via ParsedResultBody.
 */

import React from "react";
import type { ToolResultBodyProps } from "./registry";
import { BotSlug, ParsedResultBody, TaskIdentity, When } from "./ResultBodyParts";
import { LINE, MUTED, StatusPill } from "./ControlBodies";
import { deliveryTone } from "./controlResults";
import { humanize, plural } from "./parse";
import { parseCompact, parseForward, parseRoute, routeTone } from "./relayResults";

const ID = "break-all font-mono text-white/45";
const ERROR = "text-caption text-rose-100/80";

export function RouteBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseRoute} notes={(view) => (view.duplicate ? ["Replayed an earlier route with the same key."] : [])}>
      {(view) => (
        <>
          <div className={LINE} role="status">
            <StatusPill status={view.state} tone={routeTone(view.state)} />
            {view.bot && <><span className="text-white/40" aria-label="to">→</span><BotSlug slug={view.bot} /></>}
            {view.deliveryStatus && <StatusPill status={view.deliveryStatus} tone={deliveryTone(view.deliveryStatus)} />}
          </div>
          {view.error && <p className={ERROR}>{view.error}</p>}
          {view.reason && <p className={MUTED}>{view.reason}</p>}
          {view.deliveryId && <p className={`${MUTED} ${ID}`}>Delivery {view.deliveryId}</p>}
        </>
      )}
    </ParsedResultBody>
  );
}

export function ForwardBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseForward}>
      {(view) => (
        <>
          <div className={LINE} role="status">
            <StatusPill status={view.success ? "forwarded" : "not forwarded"} tone={view.success ? "good" : "bad"} />
            {view.sender && <BotSlug slug={view.sender} />}
            <span className="text-white/40" aria-label="to">→</span>
            {view.target && <BotSlug slug={view.target} />}
            <span className="tabular-nums text-white/60">
              {plural(view.forwarded, "message")}{view.total != null && view.total > view.forwarded ? ` of ${view.total}` : ""}
            </span>
            {view.deliveryStatus && <StatusPill status={view.deliveryStatus} tone={deliveryTone(view.deliveryStatus)} />}
          </div>
          {view.error && <p className={ERROR}>{view.error}</p>}
          {view.deliveryId && <p className={`${MUTED} ${ID}`}>Delivery {view.deliveryId}</p>}
        </>
      )}
    </ParsedResultBody>
  );
}

export function CompactBody(props: ToolResultBodyProps) {
  return (
    <ParsedResultBody {...props} parse={parseCompact} notes={(view) => (view.kind === "queued" && view.note ? [view.note] : [])}>
      {(view) => view.kind === "refused" ? (
        <>
          <div className={LINE} role="status">
            {view.bot && <BotSlug slug={view.bot} />}
            <StatusPill status={view.uncertain ? "uncertain" : "not compacted"} tone={view.uncertain ? "wait" : "bad"} />
          </div>
          <p className={ERROR}>{view.error}</p>
        </>
      ) : (
        <>
          <div className={LINE} role="status">
            {view.row.target && <BotSlug slug={view.row.target} />}
            <StatusPill status={view.row.status} tone={deliveryTone(view.row.status)} />
            {view.row.taskId && <TaskIdentity shortId={view.row.taskId} />}
            {view.duplicate && <span className="text-white/45">{humanize("duplicate")}</span>}
            <span className="ml-auto"><When at={view.row.at} /></span>
          </div>
          {view.row.error && <p className={ERROR}>{view.row.error}</p>}
          <p className={`${MUTED} ${ID}`}>Delivery {view.row.id}</p>
        </>
      )}
    </ParsedResultBody>
  );
}
