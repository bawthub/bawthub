"use client";

/**
 * Expanded body of an approval continuation card (TASK-1631). Ops receipts
 * reuse the TASK-1556 tool-card body (`OpsJobResultView`) and add the ids,
 * lifecycle times and quiesce it leaves out; any other MCP result lists its
 * scalar fields with the raw JSON underneath.
 */

import React from "react";
import { OpsJobResultView } from "./toolResults/OpsBodies";
import { LABEL } from "./toolResults/ResultBodyParts";
import type { OpsJobView } from "./toolResults/opsResults";
import { formatMessageTimestamp } from "./chatTimestamps";
import { genericResultFacts, opsReceiptFacts, type ContinuationFact } from "./approvalContinuationView";

const TIME_FACTS = new Set(["Submitted", "Dispatched", "Started", "Finished"]);

function FactList({ facts }: { facts: ContinuationFact[] }) {
  if (facts.length === 0) return null;
  return (
    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-caption">
      {facts.map(([label, value]) => {
        const stamp = TIME_FACTS.has(label) ? formatMessageTimestamp(value) : null;
        return (
          <React.Fragment key={label}>
            <dt className="text-white/45">{label}</dt>
            <dd className="min-w-0 break-words font-mono text-white/75 [overflow-wrap:anywhere]">
              {stamp ? <time dateTime={value} title={stamp.full}>{stamp.full}</time> : value}
            </dd>
          </React.Fragment>
        );
      })}
    </dl>
  );
}

export function ApprovalContinuationDetails({
  toolName,
  job,
  result,
  approvalRequestId,
}: {
  toolName: string;
  job: OpsJobView | null;
  result?: Record<string, unknown>;
  approvalRequestId?: string;
}) {
  if (job && result) {
    return (
      <div className="min-w-0 space-y-1.5">
        <OpsJobResultView job={job} expanded />
        <FactList facts={opsReceiptFacts(result, approvalRequestId)} />
      </div>
    );
  }
  const facts: ContinuationFact[] = [
    ["Tool", toolName],
    ...(approvalRequestId ? [["Approval", approvalRequestId] as ContinuationFact] : []),
    ...(result ? genericResultFacts(result) : []),
  ];
  return (
    <div className="min-w-0 space-y-1.5">
      <FactList facts={facts} />
      {result && (
        <section className="min-w-0 space-y-0.5">
          <h4 className={LABEL}>Result</h4>
          <pre className="max-h-64 min-w-0 overflow-auto whitespace-pre-wrap break-words rounded bg-black/30 px-1.5 py-1 font-mono text-caption leading-[1.4] text-white/70 [overflow-wrap:anywhere]">
            {JSON.stringify(result, null, 2)}
          </pre>
        </section>
      )}
    </div>
  );
}
