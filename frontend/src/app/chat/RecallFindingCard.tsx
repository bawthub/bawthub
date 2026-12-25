"use client";

import React from "react";
import { ArrowUpRight } from "lucide-react";
import CopyBtn from "./ToolCopyButton";
import { formatMessageTimestamp } from "./chatTimestamps";
import { recallSourceLabel, type RecallFinding } from "./recallResult";
import { RecordParty, useOpenRecord } from "./RecallEvidence";
import { recordTaskRef } from "./recallRecordRefs";

const MONO =
  "font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace]";

const SOURCE_RULE: Record<string, string> = {
  messages: "border-cyan-300/40",
  memories: "border-violet-300/40",
  tasks: "border-pink-300/40",
  task_details: "border-pink-300/40",
  tool_evidence: "border-amber-300/40",
  tool_args: "border-amber-300/40",
};

const ACTION =
  "inline-flex min-h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-caption font-medium text-white/60 hover:bg-white/[0.06] hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60";

/** One quoted finding with who/when/where and a copyable citation. The
 * speaker comes from this card's own read of the recall's record summary. */
export default function RecallFindingCard({ finding, expanded, speaker }: {
  finding: RecallFinding;
  expanded: boolean;
  speaker?: string;
}) {
  const when = finding.at ? formatMessageTimestamp(finding.at) : null;
  const open = useOpenRecord(finding.source, finding.id, finding.sourceBot, finding.sessionId);
  const task = recordTaskRef(finding.source, finding.id);

  return (
    <figure className="min-w-0 space-y-1" data-recall-finding={finding.citation}>
      <blockquote
        className={`border-l-2 ${SOURCE_RULE[finding.source] ?? "border-white/25"} pl-2.5 text-tool leading-[1.5] text-white/85 whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${expanded ? "" : "line-clamp-6"}`}
      >
        {finding.quote}
      </blockquote>
      <figcaption className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pl-3 text-caption text-white/55">
        <span className="font-medium text-white/70">{recallSourceLabel(finding.source)}</span>
        {(speaker || finding.sourceBot) && <RecordParty speaker={speaker} sourceBot={finding.sourceBot} />}
        {when && <time dateTime={finding.at} title={when.full}>{when.short}</time>}
        {finding.reviewRef && <span className={MONO}>review {finding.reviewRef}</span>}
        <span className="inline-flex min-w-0 items-center gap-0.5">
          <span className={`min-w-0 truncate text-white/45 ${MONO}`} title={finding.citation}>{finding.citation}</span>
          <CopyBtn
            text={finding.citation}
            className="shrink-0 rounded p-1 text-white/50 hover:bg-white/10 hover:text-white/90"
          />
        </span>
        {open && speaker !== "dream" && (
          <button type="button" className={ACTION} onClick={(event) => { event.stopPropagation(); open(); }}
            aria-label={task ? `Open ${task}` : "Open source message in chat"}>
            Open <ArrowUpRight className="h-3 w-3" aria-hidden />
          </button>
        )}
      </figcaption>
    </figure>
  );
}
