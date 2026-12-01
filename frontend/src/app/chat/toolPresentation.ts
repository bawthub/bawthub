function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

export interface ParsedNamespacedToolName {
  prefix: string;
  namespace: string;
  tool: string;
}

export function parseNamespacedToolName(name: string): ParsedNamespacedToolName | null {
  const match = /^([a-z0-9]+)__([^_][\w-]*)__([\s\S]+)$/i.exec(name.trim());
  if (!match) return null;
  return {
    prefix: match[1],
    namespace: match[2],
    tool: match[3],
  };
}

export function isMcpToolName(name: string): boolean {
  return parseNamespacedToolName(name)?.prefix === "mcp";
}

/** Codex native tool names that are the same tool as a Claude built-in. */
const TOOL_NAME_ALIASES: Readonly<Record<string, string>> = {
  shell: "Bash",
  exec_command: "Bash",
  web_search: "WebSearch",
  image_view: "Read",
};

/** Codex natives that keep their own name (and are not MCP tools). */
const CODEX_NATIVE_TOOLS = new Set(["shell", "exec_command", "file_change", "web_search", "image_view"]);

/**
 * The one routing name for a tool call (TASK-1984): strips an
 * `mcp__<server>__` prefix and maps Codex aliases onto the Claude built-in they
 * match, so `mcp__bawthub__tasks_get` (Claude) and `tasks_get` (Codex) route
 * to the same card, body and header summary. Display keeps the raw short name.
 */
export function normalizeToolName(name: string): string {
  // Aliases are Codex natives, which are never prefixed: `mcp__bawthub__web_search`
  // stays the bawthub tool, not the WebSearch built-in.
  if (parseNamespacedToolName(name)) return displayToolName(name);
  return TOOL_NAME_ALIASES[name] ?? name;
}

/**
 * True for MCP tools, whichever form the bridge recorded: Claude prefixes them
 * (`mcp__bawthub__tasks_get`), Codex records the bare snake_case name
 * (`tasks_get`). Claude built-ins are PascalCase and Codex natives are listed,
 * so neither matches.
 */
export function isMcpStyleToolName(name: string): boolean {
  if (isMcpToolName(name)) return true;
  return !CODEX_NATIVE_TOOLS.has(name) && /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(name);
}

export function displayToolName(name: string): string {
  const parsed = parseNamespacedToolName(name);
  if (!parsed) return name;
  return parsed.tool || name;
}

export function toolNamespaceDescriptor(name: string): string {
  const parsed = parseNamespacedToolName(name);
  if (!parsed) return "";
  if (parsed.prefix === "mcp") return `${parsed.namespace} MCP`;
  return parsed.namespace;
}

function isScalar(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function formatScalar(value: string | number | boolean): string {
  if (typeof value === "string") return value.trim();
  return String(value);
}

export function summarizeScalarArgs(args: unknown, maxPairs = 3): string {
  const rec = asRecord(args);
  if (!rec) return "";

  const preferredOrder = [
    "query",
    "url",
    "path",
    "file_path",
    "file",
    "pattern",
    "bot_id",
    "limit",
    "kind",
    "action",
    "name",
    "status",
  ];

  const keys = Object.keys(rec).filter((key) => {
    const value = rec[key];
    if (!isScalar(value)) return false;
    const formatted = formatScalar(value);
    return formatted.length > 0 && formatted.length <= 80;
  });

  if (!keys.length) return "";

  const ordered = [
    ...preferredOrder.filter((key) => keys.includes(key)),
    ...keys.filter((key) => !preferredOrder.includes(key)).sort(),
  ];

  return ordered
    .slice(0, Math.max(1, maxPairs))
    .map((key) => `${key}=${formatScalar(rec[key] as string | number | boolean)}`)
    .join(" · ");
}
