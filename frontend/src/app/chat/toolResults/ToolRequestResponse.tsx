"use client";

import React, { createContext, useContext, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { ToolActivityCall } from "../activity/agentActivity";
import { toolCallFailed } from "../activity/agentActivity";
import { isToolQueued } from "../activity/toolTiming";
import { requestFieldsText, requestSummary, requestText } from "./requestSummary";
import { TOOL_DISCLOSURE_TARGET } from "../toolCardSpacing";
import { WrapContext } from "../toolBodies/ToolBodyLayout";
import { useToolFullView } from "../toolFullView";

const LABEL = "shrink-0 text-caption font-medium uppercase tracking-widest text-white/65";
const TEXT = "min-w-0 break-words whitespace-pre-wrap [overflow-wrap:anywhere] text-tool leading-[1.45] text-white/85";

/** Longest request value that sits inline beside other fields. */
const SHORT_FIELD = 48;

type RequestExpansion = [boolean | null, React.Dispatch<React.SetStateAction<boolean | null>>];
const RequestExpansionContext = createContext<RequestExpansion | null>(null);

/** Keep explicit reader choices when Min temporarily unmounts the body. */
export function ToolRequestState({ children }: { children: React.ReactNode }) {
  const state = useState<boolean | null>(null);
  return <RequestExpansionContext.Provider value={state}>{children}</RequestExpansionContext.Provider>;
}

/** Untouched requests follow their actual pane layout; a reader toggle wins.
 * Stacked requests still serialize full arguments only when explicitly opened. */
export function ToolRequest({ args, defaultExpanded = false }: {
  args: unknown;
  defaultExpanded?: boolean;
}) {
  const localState = useState<boolean | null>(null);
  const [override, setOverride] = useContext(RequestExpansionContext) ?? localState;
  const opened = override ?? defaultExpanded;
  const wrap = useContext(WrapContext);
  const full = useToolFullView();
  return (
    <details open={opened} data-tool-request="1" className="group/request min-w-0"
      onClick={event => event.stopPropagation()}
      onKeyDown={event => event.stopPropagation()}
      onToggle={event => {
        // Updating the controlled open prop also emits toggle; only a native
        // change away from the rendered value represents reader intent.
        if (event.currentTarget.open !== opened) setOverride(event.currentTarget.open);
      }}>
      <summary className={`flex ${TOOL_DISCLOSURE_TARGET} min-w-0 cursor-pointer list-none items-center gap-1 rounded px-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60 [&::-webkit-details-marker]:hidden`}>
        <ChevronRight className="h-3 w-3 shrink-0 text-white/50 group-open/request:rotate-90" aria-hidden />
        <span className={LABEL}>Request</span>
        {/* TASK-3396: wrap on shows the whole summary line; off keeps one line. */}
        {!(full && opened) && <span className={`min-w-0 flex-1 text-tool text-cyan-100/85 ${wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "truncate"}`}
          data-tool-request-summary={wrap ? "wrap" : "line"}>{requestSummary(args)}</span>}
      </summary>
      {opened && <pre className={`${TEXT} tool-pane ${full ? "" : "max-h-[30vh] overflow-y-auto"} rounded border border-white/[0.06] bg-black/20 px-2 py-1 font-mono`} data-tool-request-full="1">{full ? requestFieldsText(args) : requestText(args)}</pre>}
    </details>
  );
}

/** Always-readable request for an expanded, human-readable result. It is the
 * card's only request view (TASK-2645): the exact arguments live under Raw,
 * and the card header's copy button copies them (TASK-3199). The main field
 * leads; the card's name already says what ran (TASK-3934). */
export function ToolReadableRequest({ action, fields }: {
  /** Shown only when there is no field to read. */
  action: string;
  fields: readonly { label: string; value: string }[];
}) {
  const isShort = (value: string) => value.length <= SHORT_FIELD && !value.includes("\n");
  // A long main field is named on the caption row, so its label takes no line of its own.
  const leadLabel = fields[0] && !isShort(fields[0].value) ? fields[0].label : null;
  return (
    <section aria-label="Request" data-tool-readable-request="1" className="min-w-0 space-y-1 border-b border-white/[0.06] py-1">
      <div className="flex min-w-0 items-baseline gap-1.5">
        <span className={LABEL}>Request</span>
        {leadLabel && <span aria-hidden className="text-caption text-white/65">{leadLabel}</span>}
      </div>
      {fields.length === 0 && <p className={`${TEXT} font-medium`}>{action}</p>}
      {/* TASK-3605: short fields share one wrapping row; long ones keep their own block. */}
      {fields.length > 0 && <dl className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
        {fields.map(({ label, value }, index) => {
          const short = isShort(value);
          return (
            <div key={label} className={short ? "flex min-w-0 max-w-full items-baseline gap-1" : "min-w-0 basis-full"}>
              <dt className={index === 0 && leadLabel ? "sr-only" : "shrink-0 text-caption text-white/65"}>{label}</dt>
              <dd className={index === 0 ? `${TEXT} font-medium` : TEXT}>{value}</dd>
            </div>
          );
        })}
      </dl>}
    </section>
  );
}

/** The response as copied text: the recorded string result, else JSON. */
export function responseCopyText(call: ToolActivityCall): string {
  if (call.result == null) return "";
  if (typeof call.result === "string") return call.result;
  try { return JSON.stringify(call.result, null, 2) ?? ""; } catch { return ""; }
}

export function ToolResponseLabel({ call, title = "Response", extra }: {
  call: ToolActivityCall;
  /** Pane caption; Bash calls its response "Output". */
  title?: string;
  /** Facts about the response shown on its caption row (result count, External). */
  extra?: React.ReactNode;
}) {
  const state = call.status === "pending" ? (isToolQueued(call) ? "Queued" : "Running")
    : call.stopped ? "Stopped" : call.status === "interrupted" ? "Interrupted"
      : toolCallFailed(call) ? "Failed" : null;
  return (
    <div className="flex min-h-5 min-w-0 items-center gap-1" data-tool-response-label="1">
      <span className={LABEL}>{title}</span>
      {state && <span className={`text-caption ${toolCallFailed(call) ? "text-rose-300" : "text-white/60"}`}>{state}</span>}
      {extra}
    </div>
  );
}

export function EmptyToolResponse({ call }: { call: ToolActivityCall }) {
  return <p className={`${TEXT} text-white/60`}>{call.status === "pending" ? "No response yet"
    : call.stopped ? "Stopped before it finished" : call.status === "interrupted" ? "Interrupted; outcome unknown" : "No response recorded"}</p>;
}

/** Presentational response slot; call status remains distinct from the supplied payload. */
export function ToolResponse({ call, children, label = true, fill = false, labelExtra }: {
  call: ToolActivityCall;
  children?: React.ReactNode;
  labelExtra?: React.ReactNode;
  /** False when the caller renders ToolResponseLabel elsewhere (a split pane's shared caption row). */
  label?: boolean;
  /** Stretch to the parent's height (wide split panes) so the payload box can fill it. */
  fill?: boolean;
}) {
  return (
    <section className={`min-w-0 ${fill ? "flex h-full flex-col gap-0.5" : "space-y-0.5"}`} data-tool-response="1">
      {label && <ToolResponseLabel call={call} extra={labelExtra} />}
      {children ?? <EmptyToolResponse call={call} />}
    </section>
  );
}
