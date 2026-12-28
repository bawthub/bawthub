"use client";

/**
 * Readable body for the Playwright browser tools (TASK-2622): the page it
 * ended on, then what the call produced — a returned value, console or
 * network rows, tabs or the accessibility tree. Screenshots already show
 * inline under the card, so their body only names what was captured.
 */

import React from "react";
import { ExternalLink } from "lucide-react";
import type { ToolResultBodyProps } from "./bodyProps";
import { BAD, GOOD, LABEL, PILL, ParsedResultBody, TEXT, WAIT } from "./ResultBodyParts";
import {
  consoleRows, networkRows, parseBrowser, parseSnapshot, screenshotLabel, snapshotDigest, tabRows,
  type BrowserView, type SnapshotNode,
} from "./browserResults";
import { asRecord, clip, num, plural, str, toolArgs } from "./parse";
import { normalizeToolName } from "../toolPresentation";
import { TOOL_DISCLOSURE_TARGET } from "../toolCardSpacing";
import { ResultFold, useShowAll } from "../toolFullView";

const MONO = "font-mono text-tool leading-[1.45] text-white/80 whitespace-pre-wrap break-words [overflow-wrap:anywhere]";
const LINK = "text-cyan-200/85 underline decoration-cyan-200/30 underline-offset-2 hover:text-cyan-100 break-all";

export function ExternalUrl({ url, children }: { url: string; children?: React.ReactNode }) {
  if (!/^https?:\/\//i.test(url)) return <span className="break-all text-white/60">{children ?? url}</span>;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className={LINK} onClick={(event) => event.stopPropagation()}>
      {children ?? url}
    </a>
  );
}

function PageLine({ view }: { view: BrowserView }) {
  if (!view.pageUrl && !view.pageTitle) return null;
  return (
    <div className="flex min-w-0 flex-col gap-0.5 text-caption">
      {view.pageTitle && <span className="font-medium text-white/85">{view.pageTitle}</span>}
      {view.pageUrl && (
        <span className="inline-flex min-w-0 items-center gap-1">
          <ExternalLink className="h-3 w-3 shrink-0 text-white/40" aria-hidden />
          <ExternalUrl url={view.pageUrl} />
        </span>
      )}
      {view.console && <span className="text-white/50">Console: {view.console}</span>}
    </div>
  );
}

function isScalar(value: unknown): boolean {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}

function scalarText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** A flat object as label/value rows. */
/** A nested value inside a field: lists as words, small objects and row lists as their own view. */
function FieldValue({ value, depth }: { value: unknown; depth: number }) {
  if (isScalar(value)) return <>{scalarText(value)}</>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-white/45">none</span>;
    if (value.every(isScalar)) return <>{value.map(scalarText).join(", ")}</>;
  }
  if (depth < 2) {
    const record = asRecord(value);
    if (record && Object.keys(record).length <= 30) return <Fields record={record} depth={depth + 1} />;
    const rows = tableRows(value);
    if (rows) return <Table rows={rows} />;
  }
  return <>{JSON.stringify(value)}</>;
}

function Fields({ record, depth = 0 }: { record: Record<string, unknown>; depth?: number }) {
  return (
    <dl className="grid min-w-0 grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-tool">
      {Object.entries(record).map(([key, value]) => (
        <React.Fragment key={key}>
          <dt className="truncate text-white/50">{key}</dt>
          <dd className={`${MONO} min-w-0`}><FieldValue value={value} depth={depth} /></dd>
        </React.Fragment>
      ))}
    </dl>
  );
}

/** An array of flat objects with a few shared keys, as table rows; otherwise null. */
function tableRows(value: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 200) return null;
  const rows = value.map(asRecord);
  if (!rows.every((row) => row && Object.values(row).every(isScalar))) return null;
  return new Set(rows.flatMap((row) => Object.keys(row!))).size <= 10 ? (rows as Record<string, unknown>[]) : null;
}

/** Rows of flat objects sharing keys, as a small table. */
function Table({ rows }: { rows: Record<string, unknown>[] }) {
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return (
    <div className="min-w-0 overflow-x-auto">
      <table className="text-tool tabular-nums">
        <thead>
          <tr>{keys.map((key) => <th key={key} className="px-1.5 text-left font-medium text-white/50">{key}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="odd:bg-white/[0.03]">
              {keys.map((key) => <td key={key} className="px-1.5 align-top font-mono text-white/80">{key in row ? (isScalar(row[key]) ? scalarText(row[key]) : JSON.stringify(row[key])) : ""}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The value a script returned: words as words, flat data as rows, the rest as text. */
export function ReturnedValue({ value }: { value: unknown }) {
  if (value === undefined) return <p className="text-caption text-white/50">No value returned.</p>;
  if (value === null) return <p className={MONO}>null</p>;
  if (isScalar(value)) return <p className={MONO}>{scalarText(value)}</p>;
  const record = asRecord(value);
  // Objects read as fields; nested lists and small objects render inside them.
  if (record && Object.keys(record).length <= 30) return <Fields record={record} />;
  if (Array.isArray(value)) {
    if (value.length === 0) return <p className="text-caption text-white/50">Empty list.</p>;
    if (value.every(isScalar)) {
      return <ul className="min-w-0 list-disc space-y-0.5 pl-4">{value.map((item, index) => <li key={index} className={MONO}>{scalarText(item)}</li>)}</ul>;
    }
    const rows = tableRows(value);
    if (rows) return <Table rows={rows} />;
  }
  return <pre className={MONO}>{JSON.stringify(value, null, 2)}</pre>;
}

function Console({ result }: { result?: string }) {
  const { heading, rows } = consoleRows(result);
  return (
    <>
      {heading.length > 0 && <p className="text-caption text-white/55">{heading.join(" · ")}</p>}
      {rows.length === 0 ? <p className="text-caption text-white/50">No console messages.</p> : (
        <ul className="min-w-0 space-y-0.5">
          {rows.map((row, index) => (
            <li key={index} className="flex min-w-0 items-start gap-1.5">
              <span className={`${PILL} ${row.level === "error" ? BAD : row.level === "warning" ? WAIT : GOOD}`}>{row.level}</span>
              <span className="min-w-0">
                <span className={`${TEXT} block whitespace-pre-wrap`}>{row.text}</span>
                {row.source && <span className="block break-all text-caption text-white/40">{row.source}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Network({ result }: { result?: string }) {
  const { rows, notes } = networkRows(result);
  return (
    <>
      {rows.length === 0 && <p className="text-caption text-white/50">No requests.</p>}
      <ul className="min-w-0 space-y-0.5">
        {rows.map((row, index) => (
          <li key={index} className="flex min-w-0 items-start gap-1.5 text-tool">
            {row.status != null && <span className={`${PILL} tabular-nums ${row.status >= 400 ? BAD : GOOD}`}>{row.status}</span>}
            <span className="shrink-0 font-mono text-white/60">{row.method}</span>
            <span className="min-w-0 break-all text-white/80">{row.url}</span>
          </li>
        ))}
      </ul>
      {notes.length > 0 && <p className="text-caption text-white/45">{notes.join(" ")}</p>}
    </>
  );
}

function Tabs({ result }: { result?: string }) {
  const tabs = tabRows(result);
  if (tabs.length === 0) return result ? <p className={`${TEXT} whitespace-pre-wrap`}>{result}</p> : null;
  return (
    <ul className="min-w-0 space-y-0.5">
      {tabs.map((tab) => (
        <li key={tab.index} className="flex min-w-0 items-baseline gap-1.5 text-tool">
          <span className="shrink-0 tabular-nums text-white/45">{tab.index}</span>
          <span className="min-w-0">
            <span className={tab.current ? "font-medium text-white/90" : "text-white/75"}>{tab.title || "Untitled"}</span>
            {tab.current && <span className="ml-1 text-caption text-cyan-200/70">current</span>}
            <span className="block break-all text-caption text-white/45">{tab.url}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function TreeNode({ node, depth }: { node: SnapshotNode; depth: number }) {
  const line = (
    <span className="min-w-0 break-words [overflow-wrap:anywhere]">
      <span className="text-white/80">{node.label}</span>
      {node.text && <span className="text-white/55">: {node.text}</span>}
      {node.url && <span className="ml-1 break-all text-caption text-white/40">{node.url}</span>}
    </span>
  );
  if (node.children.length === 0) return <li className="text-tool">{line}</li>;
  return (
    <li className="text-tool">
      <ResultFold className="" defaultOpen={depth < 2}>
        <summary className="cursor-pointer marker:text-white/35">{line}<span className="ml-1 text-caption text-white/35">{node.children.length}</span></summary>
        <ul className="min-w-0 space-y-px border-l border-white/[0.06] pl-3">
          {node.children.map((child, index) => <TreeNode key={index} node={child} depth={depth + 1} />)}
        </ul>
      </ResultFold>
    </li>
  );
}

const CONTROLS_SHOWN = 12;

function Snapshot({ yaml }: { yaml: string }) {
  const tree = parseSnapshot(yaml);
  const digest = snapshotDigest(yaml);
  const { all: allControls, fixed, toggle } = useShowAll();
  const controls = allControls ? digest.controls : digest.controls.slice(0, CONTROLS_SHOWN);
  return (
    <>
      {digest.text.length > 0 && (
        <section className="min-w-0 space-y-0.5" data-snapshot-text="1">
          {(fixed ? digest.text : digest.text.slice(0, 8)).map((item, index) => (
            <p key={index} className={`${TEXT} ${fixed ? "" : "line-clamp-2"} ${item.heading ? "font-medium text-white/90" : "text-white/70"}`}>{item.line}</p>
          ))}
        </section>
      )}
      {digest.controls.length > 0 && (
        <section className="min-w-0 space-y-0.5">
          <h4 className={LABEL}>Controls <span className="tabular-nums text-white/35">{digest.controls.length}</span></h4>
          <ul className="flex min-w-0 flex-wrap gap-1">
            {controls.map((control, index) => (
              <li key={index} className={`min-w-0 max-w-full ${fixed ? "break-words" : "truncate"} rounded border border-white/10 bg-white/[0.04] px-1.5 text-caption text-white/80`} title={`${control.role} “${control.name}”`}>
                <span className="text-white/40">{control.role}</span> {control.name}
              </li>
            ))}
            {!fixed && digest.controls.length > CONTROLS_SHOWN && (
              <li>
                <button type="button" onClick={(event) => { event.stopPropagation(); toggle(); }}
                  className={`${TOOL_DISCLOSURE_TARGET} rounded px-1 text-caption text-cyan-300/80 hover:text-cyan-200`}>
                  {allControls ? "Show fewer" : `Show ${digest.controls.length - CONTROLS_SHOWN} more`}
                </button>
              </li>
            )}
          </ul>
        </section>
      )}
      <ResultFold>
        <summary className={`${TOOL_DISCLOSURE_TARGET} flex cursor-pointer list-none items-center gap-1 ${LABEL} [&::-webkit-details-marker]:hidden`}>
          <span aria-hidden className="transition-transform group-open:rotate-90">›</span>Page structure · {plural(tree.total, "element")}
        </summary>
        <ul className="min-w-0 space-y-px">{tree.roots.map((node, index) => <TreeNode key={index} node={node} depth={0} />)}</ul>
        {tree.dropped > 0 && <p className="text-caption text-white/45">{plural(tree.dropped, "more element")} not shown; Raw has the full tree.</p>}
      </ResultFold>
    </>
  );
}

/** Tools whose request is the code itself: the Ran code section would repeat it. */
const CODE_IS_REQUEST = new Set([
  "browser_run_code_unsafe", "browser_run_code", "browser_evaluate", "browser_navigate", "browser_navigate_back", "browser_resize",
  "browser_press_key", "browser_wait_for", "browser_close",
]);

/** Lines pointing at files inside the Playwright container mean nothing here. */
const CONTAINER_PATH = /(?:\.\.\/)+tmp\/\.playwright-mcp\/|\/tmp\/\.playwright-mcp\//;

/** What an action-only call did, from its own arguments, when the result adds nothing (TASK-3605). */
function actionOutcome(tool: string, args: unknown): string {
  const request = toolArgs(args);
  const width = num(request.width), height = num(request.height);
  if (tool === "browser_resize" && width && height) return `Resized to ${width} × ${height}`;
  const element = str(request.element)?.trim();
  if (tool === "browser_click") return element ? `Clicked ${clip(element, 60)}` : "Clicked";
  if (tool === "browser_type") return element ? `Typed into ${clip(element, 60)}` : "Typed";
  if (tool === "browser_hover") return element ? `Hovered ${clip(element, 60)}` : "Hovered";
  return "Done";
}

function BrowserResult({ tool, view, stamped, args }: { tool: string; view: BrowserView; stamped: boolean; args: unknown }) {
  const shot = tool === "browser_take_screenshot" ? screenshotLabel(view.result) : undefined;
  let body: React.ReactNode = null;
  // The card shows a stamped capture itself (TASK-483); say only what is true here.
  if (shot) body = <p className="text-caption text-white/60">{shot} · {stamped ? "image attached to this call" : "saved as a file; no image attached"}</p>;
  else if (tool === "browser_console_messages") body = <Console result={view.result} />;
  else if (tool === "browser_network_requests") body = <Network result={view.result} />;
  else if (tool === "browser_tabs") body = <Tabs result={view.result} />;
  else if (view.json) body = <ReturnedValue value={view.json.value} />;
  else if (view.result) body = <p className={`${TEXT} whitespace-pre-wrap`}>{view.result}</p>;
  const action = !CODE_IS_REQUEST.has(tool) && !shot && view.code ? view.code : undefined;
  const extra = Object.entries(view.sections)
    .filter(([name]) => !["Result", "Ran Playwright code", "Page", "Snapshot"].includes(name))
    .map(([name, text]) => [name, text.split("\n").filter((line) => !CONTAINER_PATH.test(line)).join("\n").trim()] as const)
    .filter(([, text]) => text);
  return (
    <>
      <PageLine view={view} />
      {body}
      {!body && !extra.length && !view.snapshot && !view.pageUrl && <p className={TEXT} data-browser-outcome="1">{actionOutcome(tool, args)}</p>}
      {action && (
        <ResultFold>
          <summary className="cursor-pointer list-none text-caption text-white/55 [&::-webkit-details-marker]:hidden">
            <span aria-hidden className="mr-1 inline-block transition-transform group-open:rotate-90">›</span>Ran code
          </summary>
          <pre className={`${MONO} rounded bg-white/[0.03] px-1.5 py-1 text-white/65`}>{action}</pre>
        </ResultFold>
      )}
      {extra.map(([name, text]) => (
        <section key={name} className="min-w-0 space-y-0.5">
          <h4 className={LABEL}>{name}</h4>
          <p className={`${TEXT} whitespace-pre-wrap`}>{text}</p>
        </section>
      ))}
      {view.snapshot && <Snapshot yaml={view.snapshot} />}
    </>
  );
}

export function BrowserBody({ call, expanded, fallback }: ToolResultBodyProps) {
  const tool = normalizeToolName(call.name);
  return (
    <ParsedResultBody call={call} expanded={expanded} fallback={fallback} parse={parseBrowser}>
      {(view) => <BrowserResult tool={tool} view={view} args={call.arguments} stamped={!!call.attachments?.some((item) => item.kind === "image")} />}
    </ParsedResultBody>
  );
}
