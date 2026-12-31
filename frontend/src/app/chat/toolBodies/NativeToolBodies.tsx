"use client";
import { type ComponentProps, type ReactNode, Suspense, useMemo, useState } from "react";
import dynamic from "@/lib/lazyImport";
import { ChevronRight } from "lucide-react";
import { imageAttachments } from "../messageTypes";
import { isWritingArgs, type ToolActivityCall, toolCallFailed } from "../activity/agentActivity";
import { asRecord, str } from "../toolMeta";
import { errorText, unwrapToolResult } from "../toolResults/parse";
import HighlightedCode from "../HighlightedCode";
import { ToolResponse } from "../toolResults/ToolRequestResponse";
import { RawToggle, ToolBodyFooter, ToolNotes } from "../toolResults/ToolResultParts";
import { ParsedResultBody } from "../toolResults/ResultBodyParts";
import { FetchedView, SearchResults, WebProse } from "../toolResults/WebMediaBodies";
import { endCutText, parseCutWebSearch, parseWebFetch } from "../toolResults/webMediaResults";
import { toolResultNeedsInspector } from "../activity/toolResultApi";
import { MONO, BLOCK_BG, FilePath, WrapPre } from "./ToolBodyLayout";
import { useOpenCardTextFit } from "./useOpenCardTextFit";
import { TOOL_DISCLOSURE_TARGET } from "../toolCardSpacing";
import { computeDiffStats, DiffStatChips, editOutcome, multiEditStats, type EditOutcome } from "./appliedFileSummary";
import { ResultFold, useToolFullView } from "../toolFullView";

const LazyToolDiffViewer = dynamic(() => import("../ToolDiffViewer"));

/** Applied edits mount their diff by default (TASK-2051), so the lazy chunk
 * suspends here behind its own placeholder instead of an outer boundary. */
function ToolDiffViewer(props: ComponentProps<typeof LazyToolDiffViewer>) {
  return (
    <Suspense fallback={
      <div aria-busy="true" className="rounded-md border border-white/[0.08] bg-white/[0.03] px-3 py-2 text-caption text-white/75">
        Loading diff…
      </div>
    }>
      <LazyToolDiffViewer {...props} />
    </Suspense>
  );
}
/** Strip the line-number prefix that Read/View results include (e.g. "1\tcode...") */
function stripLineNumbers(text: string): string {
  return text.replace(/^\d+\t/gm, "");
}

/** Strip <system-reminder> blocks injected by Claude Code into read results */
function stripSystemReminders(text: string): string {
  return text.replace(/\n?<system-reminder>[\s\S]*?<\/system-reminder>\n?/g, "").trimEnd();
}

function cleanReadResult(text: string): string {
  return stripLineNumbers(stripSystemReminders(text));
}

type NativeProps = { call: ToolActivityCall; expanded?: boolean };

/** Only supplied result data belongs in Response, never the requested edit. */
function NativeExchange({ call, response, children, expanded = false, hideResponse = false, requestShown }: NativeProps & {
  response?: ReactNode; children?: ReactNode; expanded?: boolean; hideResponse?: boolean; requestShown?: boolean;
}) {
  return (
    <div className="min-w-0 space-y-0.5">
      {!hideResponse && <ToolResponse call={call}>{response}</ToolResponse>}
      {children}
      <ToolBodyFooter args={call.arguments} requestShown={requestShown} result={call.result} expanded={expanded} />
    </div>
  );
}

/** Render even interrupted/failed partial results. No success inferred from text. */
function NativeResult({ call, text = str(call.result), filePath, plain = false, wrap }: NativeProps & {
  text?: string; filePath?: string; plain?: boolean;
  /** Set for a sentence, which wraps whatever the card's output toggle says. */
  wrap?: boolean;
}) {
  const full = useToolFullView();
  if (call.result == null || text === "") return undefined;
  return (
    <div className={`group/block relative min-w-0 rounded-md border border-white/[0.06] ${BLOCK_BG} overflow-hidden`}>
      <WrapPre
        className={`px-2 py-0.5 text-tool leading-[1.55] text-white/80 scrollbar-hide ${MONO}`}
        style={full ? undefined : { maxHeight: "30vh" }}
        wrap={wrap}
      >
        {plain ? text : <HighlightedCode code={text} filePath={filePath} autoDetect={!filePath} />}
      </WrapPre>
    </div>
  );
}

function resultContent(call: ToolActivityCall, options: { text?: string; filePath?: string; plain?: boolean; wrap?: boolean } = {}) {
  // Return undefined (not an empty component) so ToolResponse supplies the
  // explicit no-result/pending/interrupted fallback.
  const text = options.text ?? str(call.result);
  return call.result != null && text !== "" ? <NativeResult call={call} {...options} /> : undefined;
}

/** Fullscreen keeps Request/Response; there the SDK text shrinks to a chip (exact text in its title and Raw). */
function editResponse(call: ToolActivityCall, outcome: EditOutcome) {
  return outcome === "applied" ? (
    <span data-tool-edit-applied-chip="1" title={str(call.result)}
      className="inline-flex rounded border border-emerald-400/30 bg-emerald-500/12 px-1.5 py-0.5 text-caption font-semibold text-emerald-300">
      Applied
    </span>
  ) : resultContent(call);
}

/**
 * Applied inline edits are diff-first (the pre-TASK-1876 layout): the card
 * header names the file and ±counts (appliedFileSummary), the body is just the
 * diff lines. No Request/Response labels, disclosure or path row; the SDK
 * success text stays in Raw. A running edit uses the same layout, so the card
 * doesn't swap layouts (and change height) when it applies. Failed, unapplied
 * and fullscreen keep the exchange.
 */
const diffFirst = (outcome: EditOutcome, fullscreen: boolean) => !fullscreen && (outcome === "applied" || outcome === "pending");

function AppliedEdit({ call, expanded, children }: {
  call: ToolActivityCall; expanded: boolean; children: ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-0.5" data-tool-edit-applied="1">
      {children}
      <RawToggle result={call.result} args={call.arguments} expanded={expanded} />
    </div>
  );
}

/** Requested content/diffs mount only when open; result stays above them. */
function RequestedChange({ label, defaultOpen = false, children }: {
  label: string; defaultOpen?: boolean; children: ReactNode;
}) {
  const [opened, setOpened] = useState(defaultOpen);
  return (
    <details open={opened} data-tool-requested-change="1" className="group/change min-w-0"
      onClick={event => event.stopPropagation()}
      onKeyDown={event => event.stopPropagation()}
      onToggle={event => setOpened(event.currentTarget.open)}>
      <summary className={`flex ${TOOL_DISCLOSURE_TARGET} cursor-pointer list-none items-center gap-1 rounded px-0.5 text-caption text-white/65 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60 [&::-webkit-details-marker]:hidden`}>
        <ChevronRight className="h-3 w-3 shrink-0 group-open/change:rotate-90" aria-hidden />
        {label}
      </summary>
      {opened && <div className="min-w-0 space-y-0.5">{children}</div>}
    </details>
  );
}

/** Text that only stands in for a picture: Codex's "[image]", or Claude's list of image blocks with the bytes left out. */
function isPicturePlaceholder(text: string): boolean {
  if (text.trim() === "[image]") return true;
  try {
    const blocks: unknown = JSON.parse(text);
    return Array.isArray(blocks) && blocks.length > 0
      && blocks.every((block) => asRecord(block)?.type === "image" && asRecord(block)?.omitted === true);
  } catch {
    return false;
  }
}

export function ReadBody({ call, expanded = false }: NativeProps) {
  const args = asRecord(call.arguments);
  const filePath = str(args?.file_path);
  const result = call.result == null ? "" : cleanReadResult(str(call.result));
  // The card shows the picture itself (StepPictures). Real text and failures keep their response; Raw keeps it all.
  const pictureOnly = call.status === "completed" && !toolCallFailed(call)
    && imageAttachments(call.attachments).length > 0 && isPicturePlaceholder(result);
  return (
    <NativeExchange call={call} expanded={expanded} hideResponse={expanded && pictureOnly}
      response={resultContent(call, pictureOnly ? { text: "Image attached", plain: true } : { text: result, filePath })}>
      <FilePath path={filePath} />
    </NativeExchange>
  );
}

export function ViewBody({ call, expanded = false }: NativeProps) {
  const args = asRecord(call.arguments);
  const filePath = str(args?.file_path);
  const offset = args?.offset != null ? Number(args.offset) : null;
  const limit = args?.limit != null ? Number(args.limit) : null;
  const rangeLabel = offset != null || limit != null
    ? ` (${offset ?? 0}–${offset != null && limit != null ? offset + limit : "end"})`
    : "";
  const result = call.result == null ? "" : cleanReadResult(str(call.result));
  return (
    <NativeExchange call={call} expanded={expanded} response={resultContent(call, { text: result, filePath })}>
      <FilePath path={filePath} suffix={rangeLabel} />
    </NativeExchange>
  );
}

/** A component of its own, so reopening the disclosure measures again. */
function WrittenContent({ call, content, filePath, expanded }: {
  call: ToolActivityCall; content: string; filePath: string; expanded: boolean;
}) {
  const full = useToolFullView();
  const fitRef = useOpenCardTextFit<HTMLPreElement>(expanded && !full, "30vh", call.status);
  return (
    <div className={`group/block relative rounded-md border border-violet-500/15 ${BLOCK_BG} overflow-hidden`}>
      <WrapPre preRef={fitRef} className={`px-2 py-1 text-tool leading-[1.55] text-violet-100/90 scrollbar-hide ${MONO}`} style={full ? undefined : { maxHeight: "30vh" }}>
        <HighlightedCode code={content} filePath={filePath} drafting={isWritingArgs(call)} />
      </WrapPre>
    </div>
  );
}

export function WriteBody({ call, expanded = false }: NativeProps) {
  const args = asRecord(call.arguments);
  const filePath = str(args?.file_path);
  const content = str(args?.content);
  const lineCount = useMemo(() => content ? content.split("\n").length : 0, [content]);
  // TASK-2968: the SDK's success text is for the agent; it stays in Raw only.
  // A running write uses the same layout, so finishing never changes its height
  // (TASK-3873); the header carries its status.
  const quiet = call.status === "pending" || (call.status === "completed" && !call.error && str(call.result) !== "");
  return (
    <NativeExchange call={call} expanded={expanded} response={resultContent(call)} hideResponse={quiet} requestShown>
      <RequestedChange label={`Requested content (${lineCount} lines)`} defaultOpen={expanded}>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <span className="rounded border border-violet-400/30 bg-violet-500/12 px-1.5 py-0.5 text-caption font-semibold text-violet-300">write requested</span>
          <FilePath path={filePath} inline />
          <DiffStatChips added={lineCount} removed={0} />
        </div>
        <WrittenContent call={call} content={content} filePath={filePath} expanded={expanded} />
      </RequestedChange>
    </NativeExchange>
  );
}

function EditContent({ call, expanded = false, fullscreen = false }: NativeProps & { fullscreen?: boolean }) {
  const args = asRecord(call.arguments);
  const filePath = str(args?.file_path);
  const oldString = str(args?.old_string);
  const newString = str(args?.new_string);
  const stats = useMemo(() => computeDiffStats(oldString, newString), [oldString, newString]);
  const outcome = editOutcome(call);
  if (diffFirst(outcome, fullscreen)) return (
    <AppliedEdit call={call} expanded={expanded}>
      <ToolDiffViewer oldValue={oldString} newValue={newString} />
    </AppliedEdit>
  );
  return (
    <NativeExchange call={call} expanded={expanded || fullscreen} response={editResponse(call, outcome)} requestShown>
      <RequestedChange label={outcome === "applied" ? "Diff" : "Requested diff"}
        defaultOpen={expanded || fullscreen || outcome !== "unapplied"}>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <FilePath path={filePath} inline />
          <DiffStatChips added={stats.added} removed={stats.removed} />
        </div>
        <ToolDiffViewer oldValue={oldString} newValue={newString} fullscreen={fullscreen} />
      </RequestedChange>
    </NativeExchange>
  );
}

export function EditBody({ call, expanded = false }: NativeProps) {
  return <EditContent call={call} expanded={expanded} />;
}

export function FileChangeBody({ call, expanded = false }: NativeProps) {
  // Codex only supplies file_path/kind and a status result, never patch text.
  const args = asRecord(call.arguments);
  const filePath = str(args?.file_path);
  const kind = str(args?.kind) || "update";
  const succeeded = call.status === "completed" && call.result != null && str(call.result) !== "" && !toolCallFailed(call);
  const kindMeta: Record<string, { label: string; tone: string }> = {
    add:    { label: "Created", tone: "border-emerald-400/30 bg-emerald-500/12 text-emerald-300" },
    create: { label: "Created", tone: "border-emerald-400/30 bg-emerald-500/12 text-emerald-300" },
    update: { label: "Updated", tone: "border-amber-400/30 bg-amber-500/12 text-amber-300" },
    delete: { label: "Deleted", tone: "border-rose-400/30 bg-rose-500/12 text-rose-300" },
  };
  const meta = kindMeta[kind] ?? kindMeta.update;
  // TASK-3605: a command's {output, exitCode} result reads as its outcome and
  // the reason it stopped, not an escaped JSON string.
  const run = asRecord(call.result);
  const exitCode = typeof run?.exitCode === "number" ? run.exitCode : undefined;
  if (run && exitCode !== undefined) {
    const output = str(run.output) ?? "";
    const reason = output.split("\n").map((line) => line.trim()).filter(Boolean).slice(-2).join("\n");
    return (
      <NativeExchange call={call} expanded={expanded} response={
        <div className="min-w-0 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {filePath && <FilePath path={filePath} inline />}
            <span className={`rounded border px-1.5 py-0.5 text-caption font-semibold ${exitCode === 0 ? meta.tone : kindMeta.delete.tone}`}>
              {exitCode === 0 ? meta.label : `Failed · exit ${exitCode}`}
            </span>
          </div>
          {exitCode !== 0 && <p className="text-caption text-white/45 italic">No successful patch recorded.</p>}
          {exitCode !== 0 && reason && <p className="whitespace-pre-wrap break-words text-caption text-rose-100/85 [overflow-wrap:anywhere]">{reason}</p>}
          {output && (
            <ResultFold>
              <summary className="flex min-h-6 cursor-pointer list-none items-center gap-1 text-caption text-white/50 hover:text-white/75 [&::-webkit-details-marker]:hidden">
                <span aria-hidden className="transition-transform group-open:rotate-90">›</span>Output
              </summary>
              <pre className="min-w-0 whitespace-pre-wrap break-words font-mono text-caption text-white/70 [overflow-wrap:anywhere]">{output}</pre>
            </ResultFold>
          )}
        </div>
      } />
    );
  }
  return (
    <NativeExchange call={call} expanded={expanded} response={resultContent(call)}>
      <div className="flex min-w-0 items-center gap-2 flex-wrap">
        <FilePath path={filePath} inline />
        <span className={`rounded border px-1.5 py-0.5 text-caption font-semibold ${meta.tone}`}>
          {succeeded ? meta.label : `${kind} requested`}
        </span>
      </div>
      <p className="text-caption text-white/45 italic">
        {succeeded ? "Patch applied; diff content is not exposed by the SDK."
          : "Patch requested; no successful result recorded."}
      </p>
    </NativeExchange>
  );
}

function MultiEditContent({ call, expanded = false, fullscreen = false }: NativeProps & { fullscreen?: boolean }) {
  const args = asRecord(call.arguments);
  const filePath = str(args?.file_path);
  const edits = Array.isArray(args?.edits) ? args.edits : EMPTY_EDITS;
  const stats = useMemo(() => multiEditStats(edits), [edits]);
  const outcome = editOutcome(call);
  const count = `${edits.length} edit${edits.length === 1 ? "" : "s"}`;
  const diffs = edits.map((edit, i) => {
    const rec = asRecord(edit);
    if (!rec) return null;
    return (
      <div key={i} className="space-y-1">
        {edits.length > 1 && <p className="text-caption text-white/75 uppercase tracking-wider">Edit {i + 1}</p>}
        <ToolDiffViewer oldValue={str(rec.old_string)} newValue={str(rec.new_string)} fullscreen={fullscreen} />
      </div>
    );
  });
  if (diffFirst(outcome, fullscreen)) return (
    <AppliedEdit call={call} expanded={expanded}>{diffs}</AppliedEdit>
  );
  return (
    <NativeExchange call={call} expanded={expanded || fullscreen} response={editResponse(call, outcome)} requestShown>
      <RequestedChange label={outcome === "applied" ? `Diffs (${count})` : `Requested diffs (${count})`}
        defaultOpen={expanded || fullscreen || outcome !== "unapplied"}>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <FilePath path={filePath} inline />
          <DiffStatChips added={stats.added} removed={stats.removed} />
        </div>
        {diffs}
      </RequestedChange>
    </NativeExchange>
  );
}

export function MultiEditBody({ call, expanded = false }: NativeProps) {
  return <MultiEditContent call={call} expanded={expanded} />;
}

export function GlobBody({ call, expanded = false }: NativeProps) {
  const files = str(call.result).split("\n").filter(Boolean);
  return (
    <NativeExchange call={call} expanded={expanded} response={resultContent(call, { plain: true })}>
      {call.status === "completed" && !toolCallFailed(call) && call.result != null && (
        <span className="rounded border border-cyan-400/20 bg-cyan-500/10 px-1.5 py-0.5 text-caption text-cyan-300/70">
          {files.length} file{files.length === 1 ? "" : "s"}
        </span>
      )}
    </NativeExchange>
  );
}

export function GrepBody({ call, expanded = false }: NativeProps) {
  return <NativeExchange call={call} expanded={expanded} response={resultContent(call)} />;
}

export function TaskBody({ call, expanded = false }: NativeProps) {
  return <NativeExchange call={call} expanded={expanded} response={resultContent(call, { plain: true })} />;
}

/** A finished web result shown from its stored beginning, when the rest is gone. */
function StoredWebResult({ call, expanded = false, children }: NativeProps & { children: ReactNode }) {
  return (
    <NativeExchange call={call} expanded={expanded} response={
      <div className="min-w-0 space-y-2 overflow-y-auto scrollbar-hide" style={expanded ? undefined : { maxHeight: "30vh" }}>{children}</div>
    }>
      {toolResultNeedsInspector(call.resultMeta) && <ToolNotes notes={["Only the beginning of this result could be loaded."]} />}
    </NativeExchange>
  );
}

const finished = (call: ToolActivityCall) => call.status === "completed" && !toolCallFailed(call);

/** A web call's result as a sentence: why it failed, however that is wrapped, or its text. */
const webSentence = (call: ToolActivityCall) => resultContent(call, {
  text: (toolCallFailed(call) && errorText(call.result)) || undefined, plain: true, wrap: true,
});

/** TASK-3934: the answer or page reads as formatted text; failures stay plain. */
export function WebFetchBody({ call, expanded = false }: NativeProps) {
  const url = str(asRecord(call.arguments)?.url) || undefined;
  const beginning = finished(call) ? parseWebFetch(call.result) : null;
  const stored = beginning && toolResultNeedsInspector(call.resultMeta)
    ? { ...beginning, text: endCutText(beginning.text) } : beginning;
  return (
    <ParsedResultBody call={call} expanded={expanded} parse={parseWebFetch}
      fallback={stored
        ? <StoredWebResult call={call} expanded={expanded}><FetchedView view={stored} url={url} /></StoredWebResult>
        // Only a fetched JSON document is code; an error is a sentence.
        : <NativeExchange call={call} expanded={expanded} response={finished(call) ? resultContent(call) : webSentence(call)} />}>
      {(view) => <FetchedView view={view} url={url} />}
    </ParsedResultBody>
  );
}

/** Reached when a search is not in a shape the shared result rows can read. */
export function WebSearchBody({ call, expanded = false }: NativeProps) {
  const text = finished(call) ? parseWebFetch(call.result)?.text : undefined;
  if (!text) return <NativeExchange call={call} expanded={expanded} response={webSentence(call)} />;
  const cut = parseCutWebSearch(text);
  return (
    <StoredWebResult call={call} expanded={expanded}>
      {cut ? <SearchResults view={cut} expanded={expanded} /> : <WebProse text={text} />}
    </StoredWebResult>
  );
}

export function EditBodyFullscreen({ call }: NativeProps) {
  return <EditContent call={call} fullscreen />;
}

export function MultiEditBodyFullscreen({ call }: NativeProps) {
  return <MultiEditContent call={call} fullscreen />;
}

const EMPTY_EDITS: unknown[] = [];

/* ─── TaskStop / SendMessage (TASK-3605) ─────────────── */

function nativeReply(result: unknown): Record<string, unknown> | null {
  return unwrapToolResult(result, (value) => {
    const record = asRecord(value);
    return record && (typeof record.message === "string" || typeof record.success === "boolean") ? record : null;
  });
}

/** "Stopped <id>" and the command's first words; the full command folds. */
export function TaskStopBody({ call, expanded = false, fallback }: NativeProps & { fallback: ReactNode }) {
  const reply = nativeReply(call.result);
  const message = str(reply?.message) ?? "";
  const match = /^Successfully stopped task: (\S+) \(([\s\S]*)\)$/.exec(message);
  if (!match) return <>{fallback}</>;
  const [, id, command] = match;
  return (
    <NativeExchange call={call} expanded={expanded} response={
      <div className="min-w-0 space-y-1">
        <p className="min-w-0 truncate text-tool text-white/85">Stopped <span className="font-mono">{id}</span>
          <span className="text-white/55"> · {command.slice(0, 80)}{command.length > 80 ? "…" : ""}</span></p>
        <ResultFold>
          <summary className="flex min-h-6 cursor-pointer list-none items-center gap-1 text-caption text-white/50 hover:text-white/75 [&::-webkit-details-marker]:hidden">
            <span aria-hidden className="transition-transform group-open:rotate-90">›</span>Command
          </summary>
          <pre className="min-w-0 whitespace-pre-wrap break-words font-mono text-caption text-white/70 [overflow-wrap:anywhere]">{command}</pre>
        </ResultFold>
      </div>
    } />
  );
}

/** "Queued for <agent>" with the sender's summary, not the harness boilerplate. */
export function SendMessageBody({ call, expanded = false, fallback }: NativeProps & { fallback: ReactNode }) {
  const reply = nativeReply(call.result);
  const args = asRecord(call.arguments);
  const pin = asRecord(reply?.pin);
  const target = str(pin?.name) || str(args?.to) || "the agent";
  const summary = str(args?.summary);
  if (!reply || reply.success !== true) return <>{fallback}</>;
  const queued = /queued/i.test(str(reply.message) ?? "");
  return (
    <NativeExchange call={call} expanded={expanded} response={
      <p className="min-w-0 text-tool text-white/85">{queued ? "Queued for" : "Sent to"} <span className="font-mono">{target}</span>
        {summary && <span className="text-white/60"> · {summary}</span>}</p>
    } />
  );
}
