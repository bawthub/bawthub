/**
 * ToolSearch (TASK-1926): which deferred tools a lookup made available,
 * parsed into a view model. React-free. Loading a schema is not running the tool.
 */

import { displayToolName, toolNamespaceDescriptor } from "../toolPresentation";
import { asRecord, humanize, plural, str, unwrapToolResult } from "./parse";

export interface ToolSearchMatch {
  /** Fully qualified identifier, e.g. mcp__server__media_add. */
  id: string;
  /** Readable label, e.g. "Media add". */
  label: string;
  /** Server/namespace descriptor, e.g. "server MCP"; empty for built-ins. */
  namespace: string;
}

export interface ToolSearchResult {
  tools: ToolSearchMatch[];
}

const NO_MATCH = /^no matching (deferred )?tools? found\.?$/i;

export function toolSearchMatch(id: string): ToolSearchMatch {
  return { id, label: humanize(displayToolName(id)), namespace: toolNamespaceDescriptor(id) };
}

function referenceList(value: unknown): ToolSearchResult | null {
  if (typeof value === "string") return NO_MATCH.test(value.trim()) ? { tools: [] } : null;
  if (!Array.isArray(value) || value.length === 0) return null;
  const ids: string[] = [];
  for (const item of value) {
    const record = asRecord(item);
    const id = record?.type === "tool_reference" ? str(record.tool_name) : undefined;
    if (!id) return null;
    if (!ids.includes(id)) ids.push(id);
  }
  return { tools: ids.map(toolSearchMatch) };
}

export function parseToolSearch(raw: unknown): ToolSearchResult | null {
  return unwrapToolResult(raw, referenceList);
}

/** The requested names of a `select:a,b` query, or null for a keyword search. */
export function selectedNames(args: unknown): string[] | null {
  const query = str(asRecord(args)?.query)?.trim();
  if (!query?.toLowerCase().startsWith("select:")) return null;
  return query.slice(7).split(",").map((name) => name.trim()).filter(Boolean);
}

export function keywordQuery(args: unknown): string | undefined {
  return selectedNames(args) ? undefined : str(asRecord(args)?.query)?.trim();
}

export function toolSearchSummary(call: { arguments: unknown; result: unknown }): string | null {
  const parsed = parseToolSearch(call.result);
  if (!parsed) return null;
  const { tools } = parsed;
  if (tools.length === 0) return "No matching tools";
  const loaded = tools.length === 1 ? `Loaded ${tools[0].label}` : `Loaded ${plural(tools.length, "tool")}`;
  const query = keywordQuery(call.arguments);
  return query ? `${loaded} for “${query}”` : loaded;
}

/** Requested select names that came back with no reference. */
export function missingSelections(args: unknown, result: ToolSearchResult): string[] {
  const found = new Set(result.tools.map((tool) => tool.id));
  return (selectedNames(args) ?? []).filter((name) => !found.has(name) && ![...found].some((id) => displayToolName(id) === name));
}

