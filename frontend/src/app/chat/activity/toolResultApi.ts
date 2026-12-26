import { copyToClipboard } from "@/lib/clipboard";

export interface ToolResultMeta {
  recordId?: number;
  previewChars: number;
  totalChars?: number;
  totalBytes?: number;
  totalTokens?: number;
  skillContextTokens?: number;
  sha256?: string;
  contentType?: string;
  complete: boolean | null;
  available: boolean;
  legacy?: boolean;
}

export interface ToolResultPage {
  recordId: number;
  contentType: string;
  offset: number;
  content: string;
  totalChars: number;
  totalBytes: number;
  sha256: string;
  complete: boolean;
  nextOffset: number | null;
}

export const TOOL_RESULT_PAGE_CHARS = 65_536;

export class ToolResultUnavailableError extends Error {
  constructor(message = "Full output is unavailable") {
    super(message);
    this.name = "ToolResultUnavailableError";
  }
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function normalizeToolResultMeta(value: unknown): ToolResultMeta | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  return {
    recordId: finiteNumber(raw.record_id),
    previewChars: finiteNumber(raw.preview_chars) ?? 0,
    totalChars: finiteNumber(raw.total_chars),
    totalBytes: finiteNumber(raw.total_bytes),
    totalTokens: finiteNumber(raw.total_tokens),
    skillContextTokens: finiteNumber(raw.skill_context_tokens),
    sha256: typeof raw.sha256 === "string" ? raw.sha256 : undefined,
    contentType: typeof raw.content_type === "string" ? raw.content_type : undefined,
    complete: typeof raw.complete === "boolean" ? raw.complete : null,
    available: raw.available === true,
    legacy: raw.legacy === true,
  };
}

export function mergeToolResultMeta(
  base?: ToolResultMeta,
  update?: ToolResultMeta,
): ToolResultMeta | undefined {
  if (!base) return update;
  if (!update) return base;
  return {
    recordId: update.recordId ?? base.recordId,
    previewChars: Math.max(base.previewChars, update.previewChars),
    totalChars: update.totalChars ?? base.totalChars,
    totalBytes: update.totalBytes ?? base.totalBytes,
    totalTokens: update.totalTokens ?? base.totalTokens,
    skillContextTokens: update.skillContextTokens ?? base.skillContextTokens,
    sha256: update.sha256 ?? base.sha256,
    contentType: update.contentType ?? base.contentType,
    complete: update.complete === true ? true : base.complete ?? update.complete,
    available: base.available || update.available,
    legacy: base.legacy === false || update.legacy === false ? false : base.legacy || update.legacy,
  };
}

export function toolResultNeedsInspector(meta: ToolResultMeta | undefined): boolean {
  if (!meta) return false;
  if (meta.totalChars != null) return meta.totalChars > meta.previewChars;
  return meta.legacy === true || meta.complete === false;
}

export function toolResultPageUrl(
  recordId: number,
  botId: string,
  userId: string,
  offset = 0,
  limit = TOOL_RESULT_PAGE_CHARS,
): string {
  const params = new URLSearchParams({
    bot_id: botId,
    user_id: userId,
    offset: String(offset),
    limit: String(limit),
  });
  return `/api/chat/tool-calls/${recordId}/result?${params.toString()}`;
}

export function rawToolResultUrl(recordId: number, botId: string, userId: string): string {
  const params = new URLSearchParams({ bot_id: botId, user_id: userId });
  return `/api/chat/tool-calls/${recordId}/result/raw?${params.toString()}`;
}

function parseToolResultPage(value: unknown): ToolResultPage {
  if (!value || typeof value !== "object") throw new Error("Invalid tool-result page");
  const raw = value as Record<string, unknown>;
  const recordId = finiteNumber(raw.record_id);
  const offset = finiteNumber(raw.offset);
  const totalChars = finiteNumber(raw.total_chars);
  const totalBytes = finiteNumber(raw.total_bytes);
  const nextOffset = raw.next_offset === null ? null : finiteNumber(raw.next_offset);
  if (
    recordId == null || offset == null || totalChars == null || totalBytes == null ||
    typeof raw.content !== "string" || typeof raw.content_type !== "string" ||
    typeof raw.sha256 !== "string" || typeof raw.complete !== "boolean" ||
    nextOffset === undefined
  ) {
    throw new Error("Invalid tool-result page");
  }
  return {
    recordId,
    contentType: raw.content_type,
    offset,
    content: raw.content,
    totalChars,
    totalBytes,
    sha256: raw.sha256,
    complete: raw.complete,
    nextOffset,
  };
}

export async function fetchToolResultPage(
  recordId: number,
  botId: string,
  userId: string,
  offset: number,
  signal?: AbortSignal,
  limit = TOOL_RESULT_PAGE_CHARS,
): Promise<ToolResultPage> {
  const response = await fetch(toolResultPageUrl(recordId, botId, userId, offset, limit), {
    signal,
    cache: "no-store",
  });
  if (!response.ok) {
    if (response.status === 404) throw new ToolResultUnavailableError();
    throw new Error(`Failed to load output (${response.status})`);
  }
  const page = parseToolResultPage(await response.json());
  if (page.recordId !== recordId || page.offset !== offset) {
    throw new Error("Tool-result page did not match the requested range");
  }
  if (page.nextOffset != null && page.nextOffset <= offset) {
    throw new Error("Tool-result paging did not advance");
  }
  return page;
}

export async function fetchCompleteToolResult(
  recordId: number,
  botId: string,
  userId: string,
  signal?: AbortSignal,
): Promise<string> {
  const chunks: string[] = [];
  let offset = 0;
  for (;;) {
    const page = await fetchToolResultPage(recordId, botId, userId, offset, signal);
    chunks.push(page.content);
    if (page.nextOffset == null) return chunks.join("");
    offset = page.nextOffset;
  }
}

export async function copyCompleteToolResult(
  recordId: number,
  botId: string,
  userId: string,
  signal?: AbortSignal,
): Promise<boolean> {
  return copyToClipboard(await fetchCompleteToolResult(recordId, botId, userId, signal));
}

// Efficiency tier for a tool result's context cost. Small results are
// unremarkable; large ones escalate in color so a call that dumped a lot into
// context reads at a glance. Thresholds are in tokens (tune freely).
export type ResultTokenTone = "low" | "medium" | "high" | "extreme";

const RESULT_TOKEN_MEDIUM = 1_000;
const RESULT_TOKEN_HIGH = 5_000;
const RESULT_TOKEN_EXTREME = 10_000;

export function resultTokenTone(tokens: number): ResultTokenTone {
  if (tokens >= RESULT_TOKEN_EXTREME) return "extreme";
  if (tokens >= RESULT_TOKEN_HIGH) return "high";
  if (tokens >= RESULT_TOKEN_MEDIUM) return "medium";
  return "low";
}

export const RESULT_TOKEN_TONE_CLASSES: Record<
  ResultTokenTone,
  { value: string; unit: string; title: string }
> = {
  low: {
    value: "text-cyan-400/70",
    unit: "text-cyan-400/50",
    title: "Approximate tokens this result added to context",
  },
  medium: {
    value: "text-amber-400/85",
    unit: "text-amber-400/55",
    title: "This call added ~1k+ tokens to context",
  },
  high: {
    value: "text-orange-400/90",
    unit: "text-orange-400/60",
    title: "Heavy result — this call added ~5k+ tokens to context",
  },
  extreme: {
    value: "font-semibold text-red-500",
    unit: "font-normal text-red-500/70",
    title:
      "Very heavy result — this call added 10k+ tokens to context; consider a more targeted call",
  },
};

export function formatResultTokens(
  meta: ToolResultMeta | undefined,
  fallbackText?: string | null,
  toolName?: string,
): [string, string, ResultTokenTone, string] | null {
  // Skill's result is just a short ACK; its SKILL.md arrives as separate context.
  // Old calls without a measured file size must not display the misleading ACK size.
  if (toolName === "Skill" && !(meta?.skillContextTokens && meta.skillContextTokens > 0)) return null;
  let tokens = toolName === "Skill" ? meta?.skillContextTokens : meta?.totalTokens;
  let estimated = toolName === "Skill";
  if (tokens == null) {
    const chars = meta?.totalChars ?? (fallbackText ? fallbackText.length : undefined);
    if (chars == null) return null;
    tokens = chars > 0 ? Math.max(1, Math.round(chars / 4)) : 0;
    estimated = true;
  }
  if (tokens <= 0) return null;
  const label =
    tokens < 1000 ? `${tokens}` : `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`;
  const tone = resultTokenTone(tokens);
  const title = toolName === "Skill"
    ? "Estimated tokens in loaded SKILL.md (not the tool acknowledgment)"
    : RESULT_TOKEN_TONE_CLASSES[tone].title;
  return [`${estimated ? "~" : ""}${label}`, "tok", tone, title];
}
