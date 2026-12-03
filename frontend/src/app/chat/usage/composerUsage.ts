import type { Message, TokenUsage } from "../messageTypes";
import type { LiveTurnUsage } from "./liveTurnUsage";
import { isEstimatedContext } from "./contextUsage";
import { parseContextBreakdown } from "./contextBreakdown";

export interface ComposerUsage {
  usage: TokenUsage;
  model?: string | null;
  /** When the turn finished; starts its prompt-cache window. Absent while it runs. */
  completedAt?: string | number;
}

/** Select by conversation/turn identity, never by text/tool presentation phase.
 * Message membership scopes snapshots to the displayed history (and user).
 * Completed snapshots bridge the gap until history carries the final usage. */
export function selectComposerUsage(
  botId: string,
  messages: readonly Message[],
  entries: readonly LiveTurnUsage[],
): ComposerUsage | null {
  const userPositions = new Map<string, number>();
  let history: Message | undefined;
  let historyPosition = -1;
  let resetPosition = -1;
  messages.forEach((message, index) => {
    if (message.role === "user" && message.id) userPositions.set(message.id, index);
    // Totals-only usage has no context size; keep the last measured context.
    if (message.role !== "assistant" || !message.tokenUsage || message.tokenUsage.usage_status === "totals_only") return;
    history = message;
    historyPosition = index;
    if (isEstimatedContext(message.tokenUsage) || message.tokenUsage.usage_status === "reset") resetPosition = index;
  });
  const historyTurnPosition = history?.replyToMessageId
    ? (userPositions.get(history.replyToMessageId) ?? historyPosition)
    : historyPosition;
  let latest: LiveTurnUsage | undefined;
  let latestPosition = -1;
  for (const entry of entries) {
    if (entry.botId !== botId || !entry.userMessageId || entry.usage.usage_status === "totals_only") continue;
    const position = userPositions.get(entry.userMessageId);
    if (position == null || position <= resetPosition) continue;
    // A newer conversation turn supersedes an older concurrently-running one.
    // For the same turn, persisted measured usage supersedes the transient copy
    // unless the CLI's post-DONE breakdown arrived after history was hydrated.
    const sameTurn = history?.replyToMessageId === entry.userMessageId;
    const lateBreakdown = sameTurn && entry.completedAt != null &&
      parseContextBreakdown(entry.usage.context_breakdown) &&
      !parseContextBreakdown(history?.tokenUsage?.context_breakdown);
    if (history?.tokenUsage && !isEstimatedContext(history.tokenUsage) && !lateBreakdown &&
        ((sameTurn && entry.completedAt != null) || (!sameTurn && historyTurnPosition > position))) continue;
    if (position > latestPosition || (position === latestPosition && entry.updatedAt > (latest?.updatedAt ?? 0))) {
      latest = entry;
      latestPosition = position;
    }
  }
  if (latest) return { usage: latest.usage, model: latest.model, completedAt: latest.completedAt };
  return history?.tokenUsage ? {
    usage: history.tokenUsage, model: history.model,
    completedAt: history.completedAt ?? history.timestamp,
  } : null;
}
