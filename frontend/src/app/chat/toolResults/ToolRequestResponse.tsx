"use client";

import React, { createContext, useContext, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { ToolActivityCall } from "../activity/agentActivity";
import { toolCallFailed } from "../activity/agentActivity";
import { isToolQueued } from "../activity/toolTiming";
import { requestSummary, requestText } from "./requestSummary";
import { TOOL_DISCLOSURE_TARGET } from "../toolCardSpacing";
import { PaneCopyButton } from "../toolBodies/ToolBodyLayout";

const LABEL = "shrink-0 text-caption font-medium uppercase tracking-widest text-white/65";
const TEXT = "min-w-0 break-words whitespace-pre-wrap [overflow-wrap:anywhere] text-tool leading-[1.45] text-white/85";

type RequestExpansion = [boolean | null, React.Dispatch<React.SetStateAction<boolean | null>>];
const RequestExpansionContext = createContext<RequestExpansion | null>(null);

/** Keep explicit reader choices when Min temporarily unmounts the body. */
export function ToolRequestState({ children }: { children: React.ReactNode }) {
  const state = useState<boolean | null>(null);
  return <RequestExpansionContext.Provider value={state}>{children}</RequestExpansionContext.Provider>;
}

/** Untouched requests follow their actual pane layout; a reader toggle wins.
 * Stacked requests still serialize full arguments only when explicitly opened. */
export function ToolRequest({ args, defaultExpanded = false, copy = true }: {
  args: unknown;
  defaultExpanded?: boolean;
  /** False where the card header already copies this input (active previews). */
  copy?: boolean;
}) {
  const localState = useState<boolean | null>(null);
  const [override, setOverride] = useContext(RequestExpansionContext) ?? localState;
  const opened = override ?? defaultExpanded;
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
        <span className="min-w-0 flex-1 truncate text-tool text-cyan-100/85">{requestSummary(args)}</span>
        {/* Copy serializes lazily on click, so collapsed rows stay cheap. */}
        {copy && args != null && <PaneCopyButton text={() => requestText(args)} label="Request" />}
      </summary>
      {opened && <pre className={`${TEXT} tool-pane max-h-[30vh] overflow-y-auto rounded border border-white/[0.06] bg-black/20 px-2 py-1 font-mono`} data-tool-request-full="1">{requestText(args)}</pre>}
    </details>
  );
}

/** Always-readable request for an expanded, human-readable result. It is the
 * card's only request view (TASK-2645): the exact arguments live under Raw,
 * and this header copies them. */
export function ToolReadableRequest({ action, fields, copyArgs }: {
  action: string;
  fields: readonly { label: string; value: string }[];
  /** Exact arguments for the copy button; omitted, no copy button. */
  copyArgs?: unknown;
}) {
  return (
    <section aria-label="Request" data-tool-readable-request="1" className="min-w-0 space-y-1 border-b border-white/[0.06] py-1">
      <div className="flex min-w-0 items-center justify-between gap-1">
        <span className={LABEL}>Request</span>
        {copyArgs != null && <PaneCopyButton text={() => requestText(copyArgs)} label="Request" />}
      </div>
      <p className={`${TEXT} font-medium`}>{action}</p>
      {fields.length > 0 && <dl className="min-w-0 space-y-1">
        {fields.map(({ label, value }) => (
          <div key={label} className="min-w-0">
            <dt className="text-caption text-white/65">{label}</dt>
            <dd className={TEXT}>{value}</dd>
          </div>
        ))}
      </dl>}
    </section>
  );
}

/** Text a pane's copy button copies: the recorded string result, else JSON. */
export function responseCopyText(call: ToolActivityCall): string {
  if (call.result == null) return "";
  if (typeof call.result === "string") return call.result;
  try { return JSON.stringify(call.result, null, 2) ?? ""; } catch { return ""; }
}

export function ToolResponseLabel({ call, title = "Response", copyText }: {
  call: ToolActivityCall;
  /** Pane caption; Bash calls its response "Output". */
  title?: string;
  /** Overrides the copied text (defaults to the recorded result). */
  copyText?: string;
}) {
  const state = call.status === "pending" ? (isToolQueued(call) ? "Queued" : "Running")
    : call.status === "interrupted" ? "Interrupted"
      : toolCallFailed(call) ? "Failed" : null;
  // Lazy: large structured results serialize only when copied.
  const copy = copyText ?? (call.result == null || call.result === "" ? "" : () => responseCopyText(call));
  return (
    <div className="flex min-h-5 min-w-0 items-center gap-1" data-tool-response-label="1">
      <span className={LABEL}>{title}</span>
      {state && <span className={`text-caption ${toolCallFailed(call) ? "text-rose-300" : "text-white/60"}`}>{state}</span>}
      {copy ? <PaneCopyButton text={copy} label={title} /> : null}
    </div>
  );
}

export function EmptyToolResponse({ call }: { call: ToolActivityCall }) {
  return <p className={`${TEXT} text-white/60`}>{call.status === "pending" ? "No response yet"
    : call.status === "interrupted" ? "Interrupted; outcome unknown" : "No response recorded"}</p>;
}

/** Presentational response slot; call status remains distinct from the supplied payload. */
export function ToolResponse({ call, children, label = true, fill = false }: {
  call: ToolActivityCall;
  children?: React.ReactNode;
  /** False when the caller renders ToolResponseLabel elsewhere (a split pane's shared caption row). */
  label?: boolean;
  /** Stretch to the parent's height (wide split panes) so the payload box can fill it. */
  fill?: boolean;
}) {
  return (
    <section className={`min-w-0 ${fill ? "flex h-full flex-col gap-0.5" : "space-y-0.5"}`} data-tool-response="1">
      {label && <ToolResponseLabel call={call} />}
      {children ?? <EmptyToolResponse call={call} />}
    </section>
  );
}
