/**
 * Playwright browser tools (TASK-2622): every `browser_*` tool answers in the
 * same markdown shape (`### Result`, `### Ran Playwright code`, `### Page`,
 * `### Snapshot`, ...). One parser reads those sections into a view model;
 * per-tool readers pick out console rows, network rows, tabs and the
 * accessibility tree. React-free.
 */

import { asRecord, clip, finishedResult, num, plural, str, toolArgs, unwrapToolResult, type Json } from "./parse";
import type { PageCheck, PageHandoff } from "@/lib/pageHandoff";
import { normalizeToolName } from "../toolPresentation";

export const BROWSER_TOOLS = [
  "browser_run_code_unsafe", "browser_run_code", "browser_take_screenshot", "browser_evaluate", "browser_navigate",
  "browser_navigate_back", "browser_resize", "browser_snapshot", "browser_click", "browser_type", "browser_wait_for",
  "browser_tabs", "browser_console_messages", "browser_network_requests", "browser_network_request", "browser_press_key",
  "browser_fill_form", "browser_hover", "browser_close", "browser_select_option", "browser_drag", "browser_drop",
  "browser_handle_dialog", "browser_file_upload", "web_browse",
] as const;

export interface BrowserView {
  /** Section bodies by heading, e.g. `Result`, `Page`, `Snapshot`. */
  sections: Record<string, string>;
  /** `### Result` text, unfenced. */
  result?: string;
  /** The result parsed as JSON when it is JSON. */
  json?: { value: unknown };
  /** Code Playwright ran, unfenced. */
  code?: string;
  pageUrl?: string;
  pageTitle?: string;
  /** e.g. "19 errors, 0 warnings". */
  console?: string;
  /** Accessibility tree YAML, unfenced. */
  snapshot?: string;
}

const HEADING = /^### (.+)$/;

function unfence(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```[\w-]*\n([\s\S]*?)\n?```$/.exec(trimmed);
  return fenced ? fenced[1] : trimmed;
}

function parseJson(text: string): { value: unknown } | undefined {
  const trimmed = text.trim();
  // A script that returns nothing reports the bare word `undefined`.
  if (trimmed === "undefined") return { value: undefined };
  if (!trimmed || !/^[[{"\d-]|^(true|false|null)$/.test(trimmed)) return undefined;
  try {
    return { value: JSON.parse(trimmed) };
  } catch {
    return undefined;
  }
}

function pageField(page: string | undefined, label: string): string | undefined {
  if (!page) return undefined;
  const line = page.split("\n").find((item) => item.startsWith(`- ${label}:`));
  return str(line?.slice(label.length + 3).trim());
}

function sectionsOf(value: unknown): BrowserView | null {
  if (typeof value !== "string" || !value.startsWith("### ")) return null;
  const sections: Record<string, string> = {};
  let current: string | null = null;
  const lines: string[] = [];
  const flush = () => {
    if (current) sections[current] = lines.join("\n").trim();
    lines.length = 0;
  };
  for (const line of value.split("\n")) {
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      current = heading[1].trim();
    } else {
      lines.push(line);
    }
  }
  flush();
  if (Object.keys(sections).length === 0) return null;
  const snapshot = sections.Snapshot != null ? snapshotOutline(sections.Snapshot) : undefined;
  // A snapshot that is not a whole outline is unreadable here; use the generic body.
  if (sections.Snapshot != null && snapshot === undefined) return null;
  const result = sections.Result != null ? unfence(sections.Result) : undefined;
  const page = sections.Page;
  return {
    sections,
    result,
    json: result != null ? parseJson(result) : undefined,
    code: sections["Ran Playwright code"] != null ? unfence(sections["Ran Playwright code"]) : undefined,
    pageUrl: pageField(page, "Page URL"),
    pageTitle: pageField(page, "Page Title"),
    console: pageField(page, "Console"),
    snapshot,
  };
}

/**
 * A snapshot section is readable only as a complete ```yaml fence whose lines
 * are outline items. Prose, an unclosed fence or a stray line means the text
 * is not a whole outline; leave it unparsed so the body falls back.
 */
function snapshotOutline(section: string): string | undefined {
  const fenced = /^```(?:yaml)?\n([\s\S]*?)\n?```$/.exec(section.trim());
  if (!fenced) return undefined;
  const lines = fenced[1].split("\n").filter((line) => line.trim());
  return lines.every((line) => /^\s*-\s/.test(line) || /^\s+\S/.test(line)) ? fenced[1] : undefined;
}

const TEXT_ROLES = new Set(["heading", "paragraph", "text", "alert", "status", "alertdialog"]);
const CONTROL_ROLES = new Set(["link", "button", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "tab", "menuitem", "option", "slider"]);
const OUTLINE_LINE = /^\s*-\s+([a-z]+)(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s+\[[^\]]*\])*\s*(?::\s*(.*))?$/;

export interface SnapshotDigest {
  /** Headings and visible text, in page order. */
  text: { heading: boolean; line: string }[];
  /** Named controls as "role name". */
  controls: { role: string; name: string }[];
}

/** TASK-3605: what a person sees on the page (headings, text, named
 * controls) read out of the accessibility outline; the tree stays folded. */
export function snapshotDigest(yaml: string): SnapshotDigest {
  const text: SnapshotDigest["text"] = [];
  const controls: SnapshotDigest["controls"] = [];
  for (const line of yaml.split("\n")) {
    const match = OUTLINE_LINE.exec(line);
    if (!match) continue;
    const [, role, name, rest] = match;
    const value = (name ?? rest?.replace(/^"|"$/g, "") ?? "").trim();
    if (!value) continue;
    if (TEXT_ROLES.has(role)) text.push({ heading: role === "heading", line: value });
    else if (CONTROL_ROLES.has(role) && name) controls.push({ role, name: name.trim() });
  }
  return { text, controls };
}

/** The text blocks of a `web_browse` result: facts as JSON, then the page's words. Each is labelled untrusted. */
function browseBlocks(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap((block) => browseBlocks(asRecord(block)?.text));
  if (typeof value !== "string") return [];
  return value.split("\n").flatMap((line) => {
    const envelope = asRecord(parseJson(line)?.value);
    return envelope?.untrusted_content === true && typeof envelope.data === "string" ? [envelope.data] : [];
  });
}

const browseInfo = (facts: string | undefined) => (facts === undefined ? null : asRecord(parseJson(facts)?.value));

/** What a `web_browse` step reported beside the page's words: its title, or its error. */
export const browseFacts = (result: unknown): Json | null => unwrapToolResult(result, (value) => browseInfo(browseBlocks(value)[0]));

/** BawtHub's own `web_browse` tool (TASK-4657), shown like the Playwright ones. */
function browseView(value: unknown): BrowserView | null {
  const [facts, words] = browseBlocks(value);
  const info = browseInfo(facts);
  if (!info || info.error != null) return null;
  const note = [str(info.note), str(info.picture) && `Picture ${info.picture}`].filter(Boolean).join(" ");
  return { sections: note ? { Note: note } : {}, result: str(words), pageTitle: str(info.title), pageUrl: str(info.url) };
}

function pageCheck(value: unknown): PageCheck | null {
  const given = asRecord(value);
  const [x, y, width, height, shape] = ["x", "y", "width", "height", "shape"].map((side) => num(given?.[side]));
  return x != null && y != null && width && height && shape ? { x, y, width, height, shape } : null;
}

/** The page a `web_browse` handoff put in front of the user, while it can still be open (TASK-4620). */
export function handedPage(call: { name: string; arguments: unknown; status?: string; error?: boolean; result?: unknown }): PageHandoff | null {
  if (normalizeToolName(call.name) !== "web_browse" || toolArgs(call.arguments).action !== "handoff") return null;
  return finishedResult(call, (raw) => unwrapToolResult(raw, (value) => {
    const facts = browseInfo(browseBlocks(value)[0]);
    const page = asRecord(facts?.handoff);
    const [id, site, until] = [str(page?.id), str(page?.site), num(page?.until)];
    if (!id || !site || until == null || Date.now() >= until * 1000) return null;
    return { id, site, why: str(page?.why) ?? "", url: str(page?.url) ?? null, check: pageCheck(page?.check) };
  }));
}

export function parseBrowser(raw: unknown): BrowserView | null {
  return unwrapToolResult(raw, (value) => sectionsOf(value) ?? browseView(value));
}

/* ─── Per-tool readers ──────────────────────────────────── */

export interface ConsoleRow { level: string; text: string; source?: string }

/** `[ERROR] text @ url:line` lines; anything else is kept as a plain row. */
export function consoleRows(result: string | undefined): { heading: string[]; rows: ConsoleRow[] } {
  const heading: string[] = [];
  const rows: ConsoleRow[] = [];
  for (const line of (result ?? "").split("\n")) {
    if (!line.trim()) continue;
    const match = /^\[(\w+)\]\s?(.*?)(?:\s@\s(\S+))?$/.exec(line);
    if (match) rows.push({ level: match[1].toLowerCase(), text: match[2], source: match[3] });
    else if (rows.length === 0) heading.push(line.trim());
    else rows[rows.length - 1].text += `\n${line}`;
  }
  return { heading, rows };
}

export interface NetworkRow { method: string; url: string; status?: number; statusText?: string }

/** `12. [GET] https://x => [200] OK` lines, plus any trailing note. */
export function networkRows(result: string | undefined): { rows: NetworkRow[]; notes: string[] } {
  const rows: NetworkRow[] = [];
  const notes: string[] = [];
  for (const line of (result ?? "").split("\n")) {
    if (!line.trim()) continue;
    const match = /^(?:\d+\.\s+)?\[(\w+)\]\s+(\S+)(?:\s+=>\s+\[(\d+)\]\s*(.*))?$/.exec(line.trim());
    if (match) rows.push({ method: match[1], url: match[2], status: match[3] ? Number(match[3]) : undefined, statusText: str(match[4]) });
    else notes.push(line.trim());
  }
  return { rows, notes };
}

export interface TabRow { index: number; current: boolean; title: string; url: string }

/** `- 0: (current) [Title](url)` lines. */
export function tabRows(result: string | undefined): TabRow[] {
  const rows: TabRow[] = [];
  for (const line of (result ?? "").split("\n")) {
    const match = /^-\s+(\d+):\s+(\(current\)\s+)?\[(.*)\]\((.*)\)\s*$/.exec(line.trim());
    if (match) rows.push({ index: Number(match[1]), current: !!match[2], title: match[3], url: match[4] });
  }
  return rows;
}

/** `- [Screenshot of viewport](path)`: the label, without the container path. */
export function screenshotLabel(result: string | undefined): string | undefined {
  const match = /^-\s+\[([^\]]+)\]\(/m.exec(result ?? "");
  return match?.[1];
}

export interface SnapshotNode {
  /** Role and name, ref and cursor hints dropped. */
  label: string;
  /** Inline text after the colon, e.g. a paragraph's words. */
  text?: string;
  /** `/url: ...` property, kept as a link target. */
  url?: string;
  children: SnapshotNode[];
}

const SNAPSHOT_HINTS = /\s*\[(?:ref|cursor|active|level|checked|expanded|selected|disabled|pressed)[^\]]*\]/g;

/**
 * The accessibility tree from Playwright's YAML outline. Nodes past `limit`
 * are dropped and counted so a huge page stays cheap to render.
 */
export function parseSnapshot(yaml: string | undefined, limit = 600): { roots: SnapshotNode[]; total: number; dropped: number } {
  const roots: SnapshotNode[] = [];
  // A dropped node stays on the stack (node null) so its own properties and
  // children are never attributed to a retained ancestor.
  const stack: { indent: number; node: SnapshotNode | null }[] = [];
  let total = 0;
  let dropped = 0;
  for (const line of (yaml ?? "").split("\n")) {
    const match = /^(\s*)-\s+(.*)$/.exec(line);
    if (!match) continue;
    const indent = match[1].length;
    const body = match[2];
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const top = stack[stack.length - 1];
    const parent = top?.node;
    const prop = /^\/(\w+):\s*(.*)$/.exec(body);
    if (prop) {
      if (parent && prop[1] === "url") parent.url = prop[2];
      continue;
    }
    total += 1;
    if (total > limit || (top && top.node === null)) {
      dropped += 1;
      stack.push({ indent, node: null });
      continue;
    }
    const colon = body.match(/^((?:[^":]|"(?:[^"\\]|\\.)*")*):\s*(.*)$/);
    const head = (colon ? colon[1] : body).replace(SNAPSHOT_HINTS, "").trim();
    const text = colon ? str(colon[2].trim()) : undefined;
    const node: SnapshotNode = { label: head, text, children: [] };
    (parent ? parent.children : roots).push(node);
    stack.push({ indent, node });
  }
  return { roots, total, dropped };
}

/* ─── Header summary ────────────────────────────────────── */

function firstLine(text: string | undefined): string | undefined {
  return str(text?.split("\n").find((line) => line.trim()));
}

function valueLine(view: BrowserView): string | undefined {
  if (view.json) {
    const value = view.json.value;
    if (value === undefined) return "No value returned";
    if (value === null) return "Returned null";
    if (typeof value === "string") return clip(value);
    if (Array.isArray(value)) return `Returned ${plural(value.length, "item")}`;
    const record = asRecord(value);
    if (record) return `Returned ${plural(Object.keys(record).length, "field")}`;
    return clip(String(value));
  }
  const line = firstLine(view.result);
  return line ? clip(line) : undefined;
}

/**
 * A `web_browse` header says what the step did ("click Snell's law"). It reads
 * the request alone, so it is the same while running, after a failure, and when
 * the stored result is only a preview. Null for any other tool.
 */
export function browseStep(call: { name: string; arguments: unknown }): string | null {
  if (normalizeToolName(call.name) !== "web_browse") return null;
  const args = toolArgs(call.arguments);
  const action = str(args.action) ?? "";
  const at = num(args.x) != null && num(args.y) != null ? `at ${args.x}, ${args.y}` : undefined;
  const target = str(args.target) ?? at;
  switch (action) {
    case "open":
      return clip(str(args.url)?.replace(/^https?:\/\/(?:www\.)?/, "") ?? action);
    case "type":
      return clip([action, str(args.text) && `“${args.text}”`, target && (at === target ? at : `in ${target}`)].filter(Boolean).join(" "));
    case "key":
      return clip(`press ${str(args.text) ?? "a key"}`);
    case "handoff":
      return "hand it to you";
    case "scroll":
      return (num(args.amount) ?? 1) < 0 ? "scroll up" : "scroll down";
    default:
      return clip([action, target].filter(Boolean).join(" "));
  }
}

export function browserSummary(call: { name: string; arguments: unknown; result: unknown; status?: string; error?: boolean }): string | null {
  const view = finishedResult(call, parseBrowser);
  if (!view) return null;
  const args = toolArgs(call.arguments);
  const tool = normalizeToolName(call.name);
  const page = view.pageTitle ?? view.pageUrl;
  switch (tool) {
    case "browser_navigate":
    case "browser_navigate_back":
    case "browser_snapshot":
      return page ? clip(page) : null;
    case "browser_take_screenshot":
      return screenshotLabel(view.result) ?? "Screenshot";
    case "browser_resize": {
      const width = num(args.width);
      const height = num(args.height);
      return width != null && height != null ? `${width} × ${height}` : null;
    }
    case "browser_click":
    case "browser_hover":
    case "browser_type":
    case "browser_select_option": {
      const target = str(args.element) ?? str(args.target) ?? str(args.ref);
      return target ? clip(target) : null;
    }
    case "browser_press_key":
      return str(args.key) ?? null;
    case "browser_tabs": {
      const tabs = tabRows(view.result);
      return tabs.length ? plural(tabs.length, "tab") : valueLine(view) ?? null;
    }
    case "browser_console_messages": {
      const { heading, rows } = consoleRows(view.result);
      return heading[0] ? clip(heading[0]) : plural(rows.length, "message");
    }
    case "browser_network_requests": {
      const { rows } = networkRows(view.result);
      return plural(rows.length, "request");
    }
    default:
      return valueLine(view) ?? (page ? clip(page) : null);
  }
}
