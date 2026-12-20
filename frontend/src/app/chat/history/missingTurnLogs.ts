import type { Message } from "../useChatStore";
import type { TurnLogRecord } from "./turnLogMessages";

/** Select before response hydration; the merge must still recheck live state. */
export function missingTurnLogs(
  turns: TurnLogRecord[],
  history: Message[],
  live: Message[],
): TurnLogRecord[] {
  const knownIds = new Set([...history, ...live].map((message) => message.id).filter(Boolean));
  const knownContents = new Set(
    [...history, ...live]
      .filter((message) => message.role === "user" && typeof message.content === "string")
      .map((message) => (message.content as string).trim()),
  );
  const missing: TurnLogRecord[] = [];
  // The mapper and nonempty-history merge admit duplicate prompts oldest first.
  for (const turn of [...turns].reverse()) {
    const prompt = (turn.user_prompt || "").trim();
    const userId = turn.trigger_message_id || (turn.id ? `${turn.id}-user` : undefined);
    if ((userId && knownIds.has(userId)) || (prompt && knownContents.has(prompt))) continue;
    // History omits hidden (ignored) rows on purpose; never resurrect them.
    if (turn.trigger_hidden) continue;
    // A delivery (bot message, wake-up) that failed before it ran never
    // stored its prompt; its failure notice already says so. Rebuilding it
    // would show an authorless "Unknown participant" bubble.
    if (turn.status === "error" && turn.id?.startsWith("turn-delivery-")) continue;
    // Nonempty history only admits assistants paired with a synthesized user.
    // Empty history retains the existing response-only legacy fallback.
    if (!prompt && history.length > 0) continue;
    missing.push(turn);
    if (history.length > 0 && prompt) knownContents.add(prompt);
  }
  return missing.reverse();
}
