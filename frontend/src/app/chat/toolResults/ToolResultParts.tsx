"use client";

/**
 * Shared building blocks for readable tool-result renderers (TASK-1519,
 * TASK-1556). A full expansion shows the readable request before the result.
 * Notes and disclaimers stay in one muted line, and the exact payload stays
 * behind a Raw toggle that opens at the result rather than the request.
 */

import React, { createContext, useContext, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Info } from "lucide-react";
import type { ToolActivityCall } from "../activity/agentActivity";
import { toolResultNeedsInspector } from "../activity/toolResultApi";
import { useCompleteToolResult } from "./useCompleteToolResult";
import GenericToolResultBody from "../GenericToolResultBody";
import { MAX_HIGHLIGHT_CHARS } from "../HighlightedCode";
import { TOOL_DISCLOSURE_TARGET } from "../toolCardSpacing";
import { ToolReadableRequest, ToolRequest } from "./ToolRequestResponse";
import { readableResultRequest } from "./readableResultRequest";
import { requestIsCut } from "./requestSummary";
import { ResultFold, useToolFullView } from "../toolFullView";

export const RESULT_FRAME =
  "tool-pane min-w-0 space-y-0.5 rounded-md border border-white/[0.06] bg-slate-950/60 px-1 py-0.5";

export function ToolResultFrame({ children, requestCall, ...rest }: React.HTMLAttributes<HTMLDivElement> & {
  /** Only full expansions show the readable request; medium previews stay response-first. */
  requestCall?: ToolActivityCall;
}) {
  const request = requestCall && readableResultRequest(requestCall);
  return (
    <div className={RESULT_FRAME} {...rest}>
      {request && <ToolReadableRequest {...request} />}
      <ReadableRequestShown.Provider value={!!request}>{children}</ReadableRequestShown.Provider>
    </div>
  );
}

/** TASK-2645: true inside a frame that already shows the readable request, so
 * the footer doesn't repeat it as a disclosure; the exact request moves to Raw. */
const ReadableRequestShown = createContext(false);

export interface ParsedToolResult<T> {
  /** Parsed view model, from the stored preview or the complete result. */
  value: T | null;
  /** True while the complete result is being fetched. */
  loading: boolean;
  /** True when the call finished without an error flag. */
  completed: boolean;
  /** The exact stored result `value` came from, for Raw. */
  raw: unknown;
}

/**
 * Parse a tool result for a readable renderer. Stored previews are cut at a
 * fixed size and a cut preview can still parse (a markdown heading, a JSON
 * prefix that happens to close), so whenever the record says more is stored
 * the preview is never rendered: the complete result is fetched once (shared
 * cache key with the generic inspector) and parsed instead. If it cannot be
 * fetched, `value` stays null and the caller falls back.
 */
export function useParsedToolResult<T>(call: ToolActivityCall, parse: (raw: unknown) => T | null): ParsedToolResult<T> {
  const truncated = toolResultNeedsInspector(call.resultMeta);
  const preview = useMemo(() => (truncated ? null : parse(call.result)), [truncated, call.result, parse]);
  const completed = call.status === "completed" && call.error !== true;
  const full = useCompleteToolResult(call.resultMeta, { enabled: completed && truncated });
  const fullValue = useMemo(() => (full.text != null ? parse(full.text) : null), [full.text, parse]);
  return truncated
    ? { value: fullValue, loading: full.loading, completed, raw: full.text }
    : { value: preview, loading: false, completed, raw: call.result };
}

/**
 * Notes and disclaimers collapsed into one muted line. Native <details> keeps
 * the text in the document (searchable, readable by assistive tech) while
 * showing only the first note until opened.
 */
export function ToolNotes({ notes, label = "Notes" }: { notes: string[]; label?: string }) {
  if (notes.length === 0) return null;
  const more = notes.length - 1;
  return (
    <ResultFold className="group min-w-0 text-caption leading-[1.45] text-white/50">
      <summary className={`flex ${TOOL_DISCLOSURE_TARGET} min-w-0 cursor-pointer list-none items-center gap-1 rounded px-1 hover:text-white/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60 [&::-webkit-details-marker]:hidden`}>
        <Info className="h-3 w-3 shrink-0" aria-hidden />
        <span className="sr-only">{label}: </span>
        <span className="min-w-0 flex-1 truncate group-open:hidden">{notes[0]}</span>
        <span className="hidden min-w-0 flex-1 group-open:inline">{label}</span>
        {more > 0 && <span className="shrink-0 text-white/40 group-open:hidden">+{more}</span>}
      </summary>
      <ul className="mt-0.5 space-y-0.5 pl-5">
        {notes.map((note, index) => <li key={`${index}:${note}`}>{note}</li>)}
      </ul>
    </ResultFold>
  );
}

/** Unwrap the `{request: {...}}` envelope some tools use for their arguments. */
function flatRequest(args: unknown): unknown {
  if (args && typeof args === "object" && !Array.isArray(args)) {
    const inner = (args as Record<string, unknown>).request;
    if (inner && typeof inner === "object") return inner;
  }
  return args ?? null;
}

/** Stored text verbatim; anything else as indented JSON. */
export function rawText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2);
}

/**
 * TASK-2085: Raw text colors as JSON when it parses as JSON (a Request always
 * does), plain otherwise. Only spans are added; the text itself is unchanged.
 */
export function rawLanguage(text: string): "json" | undefined {
  if (!text || text.length > MAX_HIGHLIGHT_CHARS) return undefined;
  try {
    JSON.parse(text);
    return "json";
  } catch {
    return undefined;
  }
}

function RawBlock({ label, value, expanded }: { label: string; value: unknown; expanded: boolean }) {
  const text = rawText(value);
  const language = useMemo(() => rawLanguage(text), [text]);
  return (
    <section className="min-w-0 space-y-0.5">
      <h4 className="text-caption font-medium uppercase tracking-widest text-white/50">{label}</h4>
      <GenericToolResultBody value={value} text={text} structured={false} expanded={expanded} wide={false} language={language} />
    </section>
  );
}

/**
 * Exact payload behind a toggle: the stored result as written (never a
 * re-serialized or shortened tree), then the request, flattened out of its
 * envelope. Nothing renders until opened.
 */
/** `request={false}` where the card already shows the same Request above Raw. */
export function RawToggle({ result, args, expanded, request = true }: { result: unknown; args: unknown; expanded: boolean; request?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-t border-white/[0.06]">
      <button type="button" aria-expanded={open}
        onClick={(event) => { event.stopPropagation(); setOpen((value) => !value); }}
        className={`inline-flex ${TOOL_DISCLOSURE_TARGET} items-center gap-1 rounded px-1 text-caption font-medium text-white/55 hover:text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60`}>
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        Raw
      </button>
      {open && (
        <div className="mt-1 space-y-2" onClick={(event) => event.stopPropagation()} data-tool-raw="1">
          <RawBlock label="Result" value={result} expanded={expanded} />
          {request && <RawBlock label="Request" value={flatRequest(args)} expanded={expanded} />}
        </div>
      )}
    </div>
  );
}

/**
 * TASK-2057: a tool body's closing slot. The raw Request disclosure follows
 * the actual response/output, so at Mid the real content fills the capped
 * height first and Request may be cut off (Max reaches it); Raw stays the
 * footer. Pass `raw={false}` where the body has no Raw toggle.
 */
export function ToolBodyFooter({ args, requestArgs = args, requestShown = false, result, expanded = false, raw = true }: {
  args: unknown;
  /** Request shown in the disclosure when it differs from the recorded args (AskUserQuestion). */
  requestArgs?: unknown;
  /** The body already shows what was asked (a diff, a sent message), so a full view needn't open it again. */
  requestShown?: boolean;
  result?: unknown;
  expanded?: boolean;
  raw?: boolean;
}) {
  // The disclosure yields to Raw only when Raw exists to carry the exact request;
  // without Raw (e.g. while the complete result loads) it stays inspectable.
  const readableShown = useContext(ReadableRequestShown) && raw;
  const full = useToolFullView();
  return (
    <>
      {!readableShown && <ToolRequest args={requestArgs} defaultExpanded={full && !requestShown && requestIsCut(requestArgs)} />}
      {raw && <RawToggle result={result} args={args} expanded={expanded} request={readableShown || requestArgs !== args} />}
    </>
  );
}
