import type { BotChatState, Message } from "../chat/useChatStore";

/**
 * Bot-rail last-turn previews, derived straight from the chat store.
 *
 * TASK-1238: the rail used to subscribe to the whole `s.bots` map, so every
 * streaming store update (~10/s) re-rendered the rail and every bot item even
 * when no preview changed. These selectors return the SAME object until a
 * preview's key or snippet actually changes, so a `useChatStore(selector)`
 * subscriber only re-renders on a real preview change.
 */

/**
 * Who started the turn an assistant preview answers (TASK-2001): "user" when
 * its trigger is a person's message, "other" for bot deliveries, wake-ups,
 * dispatch and system continuations, "unknown" while the trigger row (or its
 * author) has not reached the store yet. User previews carry no origin.
 */
export type PreviewOrigin = "user" | "other" | "unknown";

export interface BotPreview {
  key: string;
  snippet: string;
  origin?: PreviewOrigin;
}

export type BotPreviews = Record<string, BotPreview>;

type PreviewRole = "user" | "assistant";
type BotsState = Record<string, BotChatState>;

export const EMPTY_BOT_PREVIEWS: BotPreviews = {};

export function previewSnippet(content: string): string {
  const line = content
    .split(/\r?\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .at(-1) ?? "";
  return line.length > 118 ? `${line.slice(0, 115).trimEnd()}...` : line;
}

/**
 * Origin of the turn answered by `messages[index]`: its exact trigger by
 * replyToMessageId, else the nearest earlier user-role row. Only a canonical
 * user author counts as user-started; bot and system authors (deliveries,
 * wake-ups, dispatch, approval continuations) do not, unless a person steered
 * that exact turn (a user row whose interruptSourceMessageId is the trigger).
 * A reminder the user asked for is theirs, whoever wrote its prompt (TASK-4087).
 */
export function assistantTurnOrigin(messages: Message[], index: number): PreviewOrigin {
  const replyTo = messages[index]?.replyToMessageId;
  let trigger: Message | undefined;
  for (let i = index - 1; i >= 0; i--) {
    const message = messages[i];
    if (replyTo ? message.id === replyTo : message.role === "user") {
      trigger = message;
      break;
    }
  }
  if (!trigger && replyTo) trigger = messages.find((message) => message.id === replyTo);
  const entityType = trigger?.author?.entityType;
  if (trigger?.scheduler?.for_user) return "user";
  if (!trigger || !entityType || trigger.author?.status === "unknown") return "unknown";
  if (entityType === "user") return "user";
  const triggerId = trigger.id;
  const steered = !!triggerId && messages.some((message) =>
    message.role === "user" && message.interruptSourceMessageId === triggerId &&
    message.author?.entityType === "user" && message.author.status !== "unknown");
  return steered ? "user" : "other";
}

export function lastRolePreview(messages: Message[], role: PreviewRole): BotPreview | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== role || !message.content.trim()) continue;
    const snippet = previewSnippet(message.content);
    if (!snippet) continue;
    const preview: BotPreview = {
      key: message.id || `${message.timestamp ?? ""}:${message.content.length}`,
      snippet,
    };
    if (role === "assistant") preview.origin = assistantTurnOrigin(messages, i);
    return preview;
  }
  return null;
}

export function computeBotPreviews(bots: BotsState, role: PreviewRole): BotPreviews {
  const previews: BotPreviews = {};
  for (const [botId, botState] of Object.entries(bots)) {
    const preview = lastRolePreview(botState.messages, role);
    if (preview) previews[botId] = preview;
  }
  return Object.keys(previews).length > 0 ? previews : EMPTY_BOT_PREVIEWS;
}

export function sameBotPreviews(a: BotPreviews, b: BotPreviews): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  for (const botId of aKeys) {
    const left = a[botId];
    const right = b[botId];
    if (!right || left.key !== right.key || left.snippet !== right.snippet || left.origin !== right.origin) return false;
  }
  return true;
}

/**
 * Build a selector that is a pure function of `bots` with stable output
 * identity: unchanged `bots` → cached result without recomputing; changed
 * `bots` with equal previews → the previous object.
 */
export function makeBotPreviewsSelector(role: PreviewRole) {
  let lastBots: BotsState | null = null;
  let lastPreviews: BotPreviews = EMPTY_BOT_PREVIEWS;
  return (state: { bots: BotsState }): BotPreviews => {
    if (state.bots === lastBots) return lastPreviews;
    lastBots = state.bots;
    const next = computeBotPreviews(state.bots, role);
    if (!sameBotPreviews(lastPreviews, next)) lastPreviews = next;
    return lastPreviews;
  };
}

export const selectAssistantPreviews = makeBotPreviewsSelector("assistant");
export const selectUserPreviews = makeBotPreviewsSelector("user");
