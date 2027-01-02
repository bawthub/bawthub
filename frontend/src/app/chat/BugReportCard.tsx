"use client";

import { useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { useBugReport, useBugReportStore } from "@/app/bugReports/useBugReport";
import { reportText } from "@/lib/bugReports";
import { useBotBySlug } from "@/lib/useBots";
import type { ToolActivityCall } from "./activity/agentActivity";
import { useChatBubbleSizeClasses } from "./chatBubbleSize";
import { useRememberedToolCardShape } from "./deferredToolCards";
import { TOOL_CARD_GLASS, TOOL_OUTCOME_TONE } from "./outcomeTone";
import ToolCallStatus from "./ToolCallStatus";
import { ToolCardHeaderMeta } from "./ToolCardHeaderInfo";
import { TOOL_HEADER_SPACING } from "./toolCardSpacing";
import { displayToolName } from "./toolPresentation";
import { getToolMeta } from "./toolRegistry";
import { asRecord, finishedResult, mcpTool, str, toolArgs, unwrapToolResult } from "./toolResults/parse";
import ToolTypeChip from "./ToolTypeChip";

const isBugReportName = mcpTool("bug_report");

/** The receipt of the draft this call wrote; null for a call that only listed reports, or wrote none. */
export const draftedBugReport = (call: ToolActivityCall): string | null => !isBugReportName(call.name) ? null
  : finishedResult(call, (raw) => unwrapToolResult(raw, (value) => {
    const answer = asRecord(value);
    return answer?.status === "drafted" ? str(answer.receipt) ?? null : null;
  }));

/** TASK-4919: the one-line row of a bug report a bot drafted. Review reopens it; once settled it says how it ended. */
export default function BugReportCard({ call, receipt, anchor, shapeKey }: { call: ToolActivityCall; receipt: string; anchor: string; shapeKey: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useRememberedToolCardShape(ref, shapeKey);
  const bubbleSize = useChatBubbleSizeClasses();
  const { data: report, isPending } = useBugReport(receipt);
  const { bot } = useBotBySlug(report?.bot_id);
  const open = useBugReportStore((state) => state.open);
  const finished = report?.state === "sent" || report?.state === "declined";
  // It says how it ended as that happens; a settled row from earlier starts closed.
  const [wasOpen, setWasOpen] = useState(false);
  if (report && !finished && !wasOpen) setWasOpen(true);
  const [picked, setPicked] = useState<boolean | null>(null);
  const shown = finished && (picked ?? wasOpen);
  const title = report ? reportText(report).title : str(toolArgs(call.arguments).title) ?? "Bug report";
  const name = bot?.name ?? report?.bot_id ?? "The bot";
  const label = report?.state === "sent" ? "Sent" : report?.state === "declined" ? "Declined" : report?.state === "unsure" ? "Checking" : "Review";
  const act = () => finished ? setPicked(!shown) : open(receipt);
  return (
    <div ref={ref} data-scroll-anchor={anchor} data-tool-status={call.status} data-bug-report={report?.state}
      style={{ "--tool-fs": bubbleSize.toolText, "--tool-header-fs": bubbleSize.toolHeaderText } as CSSProperties}
      className={`tool-card @container/tool-card group/card relative overflow-clip rounded-lg border transition-colors duration-200 ${TOOL_CARD_GLASS} ${TOOL_OUTCOME_TONE.done.rim}`}>
      <div role="button" tabIndex={0} onClick={act} aria-expanded={finished ? shown : undefined}
        aria-label={finished ? `${label}: ${title}` : `Review draft bug report: ${title}`}
        onKeyDown={(event: KeyboardEvent) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); act(); } }}
        className={`tool-card-head group/tool-header flex w-full cursor-pointer items-center ${TOOL_HEADER_SPACING} bg-gradient-to-r to-transparent text-left transition-colors ${TOOL_OUTCOME_TONE.done.head}`}>
        <ToolCallStatus call={call} />
        <ToolTypeChip meta={getToolMeta(call.name)} icon={getToolMeta(call.name).icon} name={displayToolName(call.name)} />
        <span title={title} className="min-w-0 flex-1 truncate text-tool-header text-white/80">{title}</span>
        <span className="hidden @[32rem]/tool-card:contents"><ToolCardHeaderMeta call={call} /></span>
        {!isPending && <span className="shrink-0 whitespace-nowrap rounded-lg bg-sky-500/15 px-2 py-1 text-label font-medium text-sky-200">{label}</span>}
      </div>
      {shown && <p role="status" className="select-text px-2 pb-1.5 text-label text-sky-200 [overflow-wrap:anywhere]">
        {report.state === "sent" ? `Receipt: ${receipt} · ${report.fixed_in ? `Fixed in ${report.fixed_in}.` : `${name} can check when it’s fixed.`}`
          : `${report.sent_body ? "Not sent again. The first attempt may still arrive." : "Not sent."} ${name} won’t ask again about this bug.`}
      </p>}
    </div>
  );
}
