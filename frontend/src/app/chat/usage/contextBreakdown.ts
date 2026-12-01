import type { TokenUsage } from "../messageTypes";

export interface ContextCategory { name: string; tokens: number; isDeferred: boolean }
interface NamedTokens { name: string; tokens: number }
interface ContextItemGroup { total: number; tokens: number; top: NamedTokens[]; included?: number }
export interface MessageBreakdown {
  toolResultTokens: number;
  toolCallTokens: number;
  /** CLI attachment count after known non-wire transcript records are removed. */
  attachmentTokens: number;
  assistantMessageTokens: number;
  userMessageTokens: number;
  /** Earlier turns' thinking still resident, from API-reported counts (TASK-2343). */
  reasoningTokens?: number;
  /** False when some resident thinking predates tracking, so reasoningTokens is a floor. */
  reasoningComplete?: boolean;
}
export interface ContextBreakdown {
  cliTotalTokens: number;
  categories: ContextCategory[];
  skills: ContextItemGroup | null;
  mcpTools: ContextItemGroup | null;
  memoryFiles: { total: number; tokens: number } | null;
  systemPromptSections: { total: number; tokens: number } | null;
  messageBreakdown: MessageBreakdown | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function name(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim().slice(0, 160) : null;
}
function group(value: unknown, withIncluded = false): ContextItemGroup | null {
  const raw = record(value);
  if (!raw) return null;
  const total = count(raw.total);
  const tokens = count(raw.tokens);
  if (total === null || tokens === null) return null;
  const top = Array.isArray(raw.top) ? raw.top.slice(0, 10).flatMap((item): NamedTokens[] => {
    const row = record(item);
    const label = name(row?.name);
    const n = count(row?.tokens);
    return label !== null && n !== null ? [{ name: label, tokens: n }] : [];
  }) : [];
  const included = withIncluded ? count(raw.included) : null;
  return { total, tokens, top, ...(included !== null ? { included } : {}) };
}
function total(value: unknown): { total: number; tokens: number } | null {
  const raw = record(value);
  const n = count(raw?.total);
  const tokens = count(raw?.tokens);
  return n !== null && tokens !== null ? { total: n, tokens } : null;
}

/** The persisted field comes from a native CLI response, but history and SSE are untrusted JSON. */
export function parseContextBreakdown(value: unknown): ContextBreakdown | null {
  const raw = record(value);
  if (!raw || !Array.isArray(raw.categories)) return null;
  const categories = raw.categories.slice(0, 32).flatMap((value): ContextCategory[] => {
    const row = record(value);
    const label = name(row?.name);
    const tokens = count(row?.tokens);
    return label !== null && tokens !== null
      ? [{ name: label, tokens, isDeferred: row?.isDeferred === true }] : [];
  });
  if (categories.length === 0) return null;
  const messages = record(raw.message_breakdown);
  let messageBreakdown: MessageBreakdown | null = null;
  if (messages) {
    const toolResultTokens = count(messages.toolResultTokens);
    const toolCallTokens = count(messages.toolCallTokens);
    const rawAttachmentTokens = count(messages.attachmentTokens);
    const attachmentTokens = count(messages.wireAttachmentTokens);
    const assistantMessageTokens = count(messages.assistantMessageTokens);
    const userMessageTokens = count(messages.userMessageTokens);
    if (toolResultTokens !== null && toolCallTokens !== null && rawAttachmentTokens !== null
      && attachmentTokens !== null && attachmentTokens <= rawAttachmentTokens
      && assistantMessageTokens !== null && userMessageTokens !== null) {
      messageBreakdown = { toolResultTokens, toolCallTokens, attachmentTokens, assistantMessageTokens, userMessageTokens };
      const reasoningTokens = count(messages.reasoningTokens);
      if (reasoningTokens !== null) {
        messageBreakdown.reasoningTokens = reasoningTokens;
        messageBreakdown.reasoningComplete = messages.reasoningComplete === true;
      }
    }
  }
  return {
    cliTotalTokens: count(raw.cli_total_tokens) ?? 0,
    categories,
    skills: group(raw.skills, true),
    mcpTools: group(raw.mcp_tools),
    memoryFiles: total(raw.memory_files),
    systemPromptSections: total(raw.system_prompt_sections),
    messageBreakdown,
  };
}

/** Direct SDK turns already carry a native resident count, including older turns without categories. */
export function nativeContextTotal(usage: TokenUsage): number | null {
  if (usage.resident_source !== "claude_sdk_context") return null;
  if (typeof usage.resident_tokens === "number" && Number.isSafeInteger(usage.resident_tokens) && usage.resident_tokens > 0) {
    return usage.resident_tokens;
  }
  const total = parseContextBreakdown(usage.context_breakdown)?.cliTotalTokens ?? 0;
  return total > 0 ? total : null;
}

// Category identity is stable even if rows arrive in a different order or one
// disappears. Unrecognized names share the neutral Other mark; the raw names
// remain in the table, rather than silently claiming a newly invented meaning.
const CATEGORY_SLOTS = [
  { key: "System prompt", color: "system-prompt", matches: /^(system prompt|system prompts)$/i },
  { key: "System tools", color: "system-tools", matches: /^system tools?$/i },
  { key: "MCP tools", color: "mcp-tools", matches: /^(mcp tools?|mcp server instructions)$/i },
  { key: "Skills", color: "skills", matches: /^skills?$/i },
  { key: "Memory files", color: "memory-files", matches: /^memory files?$/i },
  { key: "Agents", color: "agents", matches: /^agents?$/i },
  { key: "Messages", color: "messages", matches: /^messages?$/i },
] as const;
export interface ContextSegment {
  name: string; color: string; tokens: number;
  /** Share of the Messages total allocated by transcript mix. */
  estimated?: boolean;
  /** Part of the Messages split (estimated or counted). */
  messagePart?: boolean;
  /** A counted floor: some of it predates tracking. */
  lowerBound?: boolean;
}
const MESSAGE_PARTS = [
  { field: "toolResultTokens", name: "Tool results", color: "message-tool-results" },
  { field: "toolCallTokens", name: "Tool calls", color: "message-tool-calls" },
  { field: "attachmentTokens", name: "Attachments", color: "message-attachments" },
  { field: "assistantMessageTokens", name: "Assistant", color: "message-assistant" },
  { field: "userMessageTokens", name: "User", color: "message-user" },
] as const;

/**
 * Split the Messages total. Resident reasoning is counted by the API (its
 * transcript text is redacted, so the mix can't see it); the rest is
 * allocated by transcript mix with deterministic remainders.
 */
function estimatedMessageSegments(messagesTotal: number, mix: MessageBreakdown): ContextSegment[] | null {
  const reasoning = Math.min(mix.reasoningTokens ?? 0, messagesTotal);
  const reasoningSegment: ContextSegment[] = reasoning > 0
    ? [{ name: "Reasoning", color: "message-reasoning", tokens: reasoning, messagePart: true, lowerBound: mix.reasoningComplete !== true }]
    : [];
  const total = messagesTotal - reasoning;
  const weights = MESSAGE_PARTS.map((part) => BigInt(mix[part.field]));
  const weightTotal = weights.reduce((sum, weight) => sum + weight, BigInt(0));
  if (weightTotal === BigInt(0)) {
    return reasoningSegment.length && total === 0 ? reasoningSegment : null;
  }
  const target = BigInt(total);
  const counts = weights.map((weight) => Number(weight * target / weightTotal));
  const remainders = weights.map((weight) => weight * target % weightTotal);
  const remainderOrder = remainders.map((remainder, index) => ({ remainder, index }))
    .sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  let missing = total - counts.reduce((sum, value) => sum + value, 0);
  for (const { index } of remainderOrder) {
    if (missing-- <= 0) break;
    counts[index] += 1;
  }
  return MESSAGE_PARTS.flatMap((part, index): ContextSegment[] => [
    { name: part.name, color: part.color, tokens: counts[index], estimated: true, messagePart: true },
    ...(part.field === "assistantMessageTokens" ? reasoningSegment : []),
  ]);
}
/** The CLI also reports remaining window / reserved buffer; neither is prompt content. */
export function isCapacityCategory(name: string): boolean {
  return /^(free space|auto-?compact buffer|compact buffer)$/i.test(name);
}
export function contextSegments(categories: ContextCategory[], messageBreakdown?: MessageBreakdown | null): ContextSegment[] {
  const slots = new Map<string, number>();
  let other = 0;
  for (const category of categories) {
    if (category.tokens <= 0 || category.isDeferred || isCapacityCategory(category.name)) continue;
    const slot = CATEGORY_SLOTS.find((entry) => entry.matches.test(category.name));
    if (slot) slots.set(slot.key, (slots.get(slot.key) ?? 0) + category.tokens);
    else other += category.tokens;
  }
  return [
    ...CATEGORY_SLOTS.flatMap((slot): ContextSegment[] => slots.has(slot.key)
      ? slot.key === "Messages" && messageBreakdown
        ? estimatedMessageSegments(slots.get(slot.key)!, messageBreakdown) ?? [{ name: slot.key, color: slot.color, tokens: slots.get(slot.key)! }]
        : [{ name: slot.key, color: slot.color, tokens: slots.get(slot.key)! }]
      : []),
    ...(other ? [{ name: "Other", color: "other", tokens: other }] : []),
  ];
}

/** Why this turn shows no category breakdown, from the fields the bridge persisted (TASK-1700). */
export function missingBreakdownReason(usage: TokenUsage): string {
  if (usage.context_action === "compact") return "Context was just compacted. The next turn shows the new breakdown.";
  if (usage.usage_status === "partial") return "This turn was interrupted or is still running. The breakdown is read only after a turn completes.";
  if (usage.context_breakdown_status === "unavailable") return "Claude Code didn't return the breakdown in time after this turn.";
  return "Category breakdown unavailable for this turn.";
}

/** Post-DONE /context result: a valid breakdown, or the bridge's reason for none. */
export function hasContextEnrichment(usage: TokenUsage | null | undefined): boolean {
  return !!usage && (parseContextBreakdown(usage.context_breakdown) !== null || usage.context_breakdown_status !== undefined);
}
