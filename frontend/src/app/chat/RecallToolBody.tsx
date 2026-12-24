"use client";

import React from "react";
import { Loader2 } from "lucide-react";
import type { ToolActivityCall } from "./activity/agentActivity";
import RecallFindingCard from "./RecallFindingCard";
import { CoverageChips, TONE, useRecallSpeakers } from "./RecallEvidence";
import { evidenceKey } from "./recallEvidenceApi";
import { RESULT_FRAME, ToolBodyFooter, ToolNotes, ToolResultFrame, useParsedToolResult } from "./toolResults/ToolResultParts";
import type { ToolResultBodyProps } from "./toolResults/bodyProps";
import { ToolResponse } from "./toolResults/ToolRequestResponse";
import {
  parseRecallRequest,
  parseRecallResult,
  recallStatusSummary,
  type RecallPacket,
  type RecallRequest,
} from "./recallResult";

/** Two lines of question, then one per detail; opening the card shows it all. */
const SHORT_REQUEST = "[&_[data-tool-readable-request]]:space-y-0 [&_[data-tool-readable-request]_dl]:gap-y-0 [&_[data-tool-readable-request]_dd]:line-clamp-1 [&_[data-tool-readable-request]_dl>:first-child_dd]:line-clamp-2";

/** Statuses whose detail line is the answer itself, not a disclaimer. */
const DETAIL_INLINE: ReadonlySet<RecallPacket["status"]> = new Set(["error", "unknown"]);

function StatusBlock({ packet }: { packet: RecallPacket }) {
  const summary = recallStatusSummary(packet);
  const tone = TONE[summary.tone];
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" role="status">
        <span className={`shrink-0 rounded border px-1.5 py-0.5 text-caption font-semibold ${tone.pill}`}>{summary.label}</span>
        {DETAIL_INLINE.has(packet.status) && (
          <span className={`min-w-0 text-caption leading-[1.4] ${tone.text}`}>{summary.detail}</span>
        )}
      </div>
      {packet.missing.length > 0 && (
        <p className={`min-w-0 break-words text-caption leading-[1.4] ${tone.text}`}>Not found: {packet.missing.join("; ")}</p>
      )}
      <CoverageChips coverage={packet.coverage} handle={packet.handle} />
    </div>
  );
}

/** Disclaimers and caveats, in reading order; shown as one collapsed line. */
export function recallNotes(packet: RecallPacket): string[] {
  const summary = recallStatusSummary(packet);
  return [
    DETAIL_INLINE.has(packet.status) ? null : summary.detail,
    packet.truncated ? "Some findings were shortened or left out to stay within the size limit." : null,
    packet.rejectedFindings > 0 ? `${packet.rejectedFindings} selected ${packet.rejectedFindings === 1 ? "excerpt was" : "excerpts were"} dropped because it could not be matched to the source text.` : null,
    packet.malformedFindings > 0 ? `${packet.malformedFindings} ${packet.malformedFindings === 1 ? "finding" : "findings"} could not be displayed; see the raw response.` : null,
    packet.uncertainty ?? null,
  ].filter((note): note is string => !!note);
}

/** Presentational recall view. The question leads in Med and Full (TASK-2529);
 * findings and coverage follow, then notes and raw details. */
export function RecallResultView({ call, packet, expanded, raw = call.result }: {
  call: ToolActivityCall;
  /** The exact stored result the packet was parsed from. */
  raw?: unknown;
  request: RecallRequest | null;
  packet: RecallPacket;
  expanded: boolean;
}) {
  const speakers = useRecallSpeakers(packet.handle, packet.findings.length > 0);
  return (
    // Folded with nothing found, the long question gives way to the outcome and coverage.
    <ToolResultFrame requestCall={call} data-recall-status={packet.rawStatus}
      className={!expanded && packet.findings.length === 0 ? `${RESULT_FRAME} ${SHORT_REQUEST}` : RESULT_FRAME}>
      <ToolResponse call={call}>
      {packet.findings.length > 0 && (
        <div className="min-w-0 space-y-2.5 overflow-y-auto scrollbar-hide" style={expanded ? undefined : { maxHeight: "30vh" }}>
          {packet.findings.map((finding, index) => (
            <RecallFindingCard key={`${finding.citation}:${index}`} finding={finding} expanded={expanded}
              speaker={speakers.get(evidenceKey(finding.source, finding.id))} />
          ))}
        </div>
      )}
      <StatusBlock packet={packet} />
      </ToolResponse>
      <ToolNotes notes={recallNotes(packet)} />
      <ToolBodyFooter args={call.arguments} result={raw} expanded={expanded} />
    </ToolResultFrame>
  );
}

/**
 * Body for `mcp__*__context_recall` (TASK-1519), the first entry in the tool
 * result registry. Renders the evidence packet as readable quotes; a result
 * that is not a valid packet falls back to the generic MCP body.
 */
export default function RecallToolBody({ call, expanded, fallback }: ToolResultBodyProps) {
  const request = React.useMemo(() => parseRecallRequest(call.arguments), [call.arguments]);
  const { value: packet, loading, completed, raw } = useParsedToolResult(call, parseRecallResult);

  if (completed && packet) {
    return <RecallResultView call={call} raw={raw} request={request} packet={packet} expanded={expanded} />;
  }
  if (completed && loading) {
    return (
      <ToolResultFrame requestCall={call}>
        <ToolResponse call={call}>
          <p className="flex items-center gap-1.5 text-caption text-white/60">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Loading the complete result…
          </p>
        </ToolResponse>
        <ToolBodyFooter args={call.arguments} raw={false} />
      </ToolResultFrame>
    );
  }
  if (call.status === "pending" && request) {
    return <ToolResultFrame><ToolResponse call={call} /><ToolBodyFooter args={call.arguments} raw={false} /></ToolResultFrame>;
  }
  return <>{fallback}</>;
}
