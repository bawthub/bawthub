"use client";

import React from "react";
import type { ToolResultBodyProps } from "./bodyProps";
import { BAD, ParsedResultBody, PILL, TaskIdentity, TaskStatusOf, TEXT, WAIT, GOOD } from "./ResultBodyParts";
import { clip, humanize, plural } from "./parse";
import { ResultPage } from "./ResultPage";
import {
  parseWorkingMemory, parseWorkingMemoryWrite, workingMemoryChangedFields, WRITE_HEADLINE,
  type WorkingMemoryItem, type WorkingMemoryView, type WorkingMemoryWrite,
} from "./workingMemoryResults";

function Entry({ item, expanded }: { item: WorkingMemoryItem; expanded: boolean }) {
  const title = item.objective ?? item.taskTitle;
  const clamp = expanded ? "" : "line-clamp-2";
  return (
    <li className="min-w-0 space-y-1 border-b border-white/[0.06] py-1.5" data-working-memory-entry="1">
      <p className={`${TEXT} font-medium ${clamp}`}>{title ?? "Untitled entry"}</p>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {item.status && <span title={item.status} className={`${PILL} ${item.status === "blocked" ? BAD : item.status === "active" ? GOOD : WAIT} max-w-full break-words [overflow-wrap:anywhere]`}>{expanded ? humanize(item.status) : clip(humanize(item.status), 48)}</span>}
        {item.taskShortId && <TaskIdentity shortId={item.taskShortId} />}
        <TaskStatusOf status={item.taskStatus} />
      </div>
      {item.nextAction && <p className={`${TEXT} ${clamp}`}><span className="text-cyan-200/80">Next: </span>{item.nextAction}</p>}
      {item.blockers.length > 0 && (
        <p className={`${TEXT} text-amber-100/85 ${expanded ? "" : "line-clamp-3"}`}><span className="font-medium">Blocked: </span>{item.blockers.join(" · ")}</p>
      )}
      {item.checkpoint && <p className={`text-caption text-white/65 whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${clamp}`}>Checkpoint: {item.checkpoint}</p>}
      {!title && !item.nextAction && !item.blockers.length && !item.checkpoint && <p className="text-caption text-white/60">No objective or action in this entry. Full fields in Raw.</p>}
    </li>
  );
}

function WorkingMemoryViewBody({ view, expanded }: { view: WorkingMemoryView; expanded: boolean }) {
  if (view.total === 0) return <p className="text-tool text-white/65">No working-memory entries returned.</p>;
  return (
    <>
      <p className="text-caption text-white/65">{plural(view.total, "entry", "entries")}</p>
      <ResultPage items={view.items} noun="entries">
        {page => <ul className="grid min-w-0 gap-x-4" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 26rem), 1fr))" }}>
          {page.map((item, index) => <Entry key={index} item={item} expanded={expanded} />)}
        </ul>}
      </ResultPage>
      {view.unrecognized > 0 && <p className="text-caption text-amber-100/80">{view.unrecognized} unrecognized entries available in Raw.</p>}
    </>
  );
}

function WriteBody({ write, expanded, changed }: { write: WorkingMemoryWrite; expanded: boolean; changed: string[] }) {
  const failed = write.outcome === "failed" || write.outcome === "conflict";
  const detail = write.outcome === "updated" && changed.length ? `Changed: ${changed.join(", ")}` : null;
  return (
    <div className="min-w-0 space-y-1" data-working-memory-write={write.outcome}>
      <p className={`${TEXT} font-medium ${failed ? "text-rose-200" : ""}`}>{WRITE_HEADLINE[write.outcome]}</p>
      {write.outcome === "failed" && <p className={`${TEXT} text-rose-100/85`}>{write.message ?? humanize(write.code)}</p>}
      {write.outcome === "conflict" && <p className="text-caption text-white/65">Nothing was written. The note as it stands now:</p>}
      {detail && <p className="text-caption text-white/65">{detail}</p>}
      {"item" in write && write.item && <ul className="min-w-0"><Entry item={write.item} expanded={expanded} /></ul>}
    </div>
  );
}

export function WorkingMemoryWriteBody(props: ToolResultBodyProps) {
  return <ParsedResultBody {...props} parse={parseWorkingMemoryWrite}>
    {write => <WriteBody write={write} expanded={props.expanded} changed={workingMemoryChangedFields(props.call.arguments)} />}
  </ParsedResultBody>;
}

export function WorkingMemoryBody(props: ToolResultBodyProps) {
  return <ParsedResultBody {...props} parse={parseWorkingMemory}>
    {view => <WorkingMemoryViewBody view={view} expanded={props.expanded} />}
  </ParsedResultBody>;
}
