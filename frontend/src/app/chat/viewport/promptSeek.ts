import { parseApprovalContinuation } from "../approvalContinuation";
import type { Message } from "../useChatStore";

/**
 * Prompt-navigation search across the loaded/unloaded history boundary
 * (TASK-1635). Pure: the caller supplies the existing history pager, so there
 * is exactly one paging path (history/useHistoryPagination.ts).
 */

export type PromptSeekDirection = "previous" | "next";
export type MessageNavigationFilter = "messages" | "prompts" | "turns";

/** What one call of the shared history pager did. */
export type HistoryPageOutcome =
  /** A page was fetched and committed to the store. */
  | "loaded"
  /** Nothing to fetch in that direction (end of history, or no cursor). */
  | "exhausted"
  /** Another page request already owns the window; nothing was fetched. */
  | "busy"
  /** The fetch failed; the store is unchanged. */
  | "failed"
  /** The window was replaced mid-flight (bot/thread/anchor change). */
  | "stale";

export type PromptSeekResult =
  | { kind: "found"; messageId: string }
  | { kind: "exhausted" }
  | { kind: "failed" }
  | { kind: "interrupted" };

export interface PromptSeekSource {
  getMessages: () => Message[];
  hasMorePages: (direction: PromptSeekDirection) => boolean;
  loadPage: (direction: PromptSeekDirection) => Promise<HistoryPageOutcome>;
}

/** Hang guard: a seek never fetches more than this many pages per press. */
export const PROMPT_SEEK_MAX_PAGES = 100;

/**
 * A prompt navigation stop: a user-role row a person wrote. Inter-bot
 * deliveries, scheduled wake-ups and system inputs are also role "user", so
 * require a user author and no scheduler origin. Rows without an author are
 * skipped: in stored history those are legacy bot/system inputs. Approval
 * continuations (tool results resumed after an approval) carry the user's
 * author but render as ops cards, so they are not prompts either.
 */
export function isHumanPrompt(message: Message): boolean {
  return message.role === "user"
    && Boolean(message.id)
    && message.author?.entityType === "user"
    && !message.scheduler
    && !parseApprovalContinuation(message.content);
}

/** Conversation rows, not nested tool events; prompts retain their human-only contract. */
export function isNavigationTarget(message: Message, filter: MessageNavigationFilter): boolean {
  if (filter === "prompts") return isHumanPrompt(message);
  if (filter === "turns") {
    // Start inputs share the user role, including rows without author metadata
    // (e.g. turn-log backfill). Skip ops cards and the hidden setup trigger.
    return Boolean(message.id) && message.role === "user"
      && !message.interruptSourceMessageId && !message.steerTurnId
      && !(message.author?.entityType === "system" && message.author.entityId === "setup-orientation")
      && !message.approvalNotice
      && !parseApprovalContinuation(message.content);
  }
  return Boolean(message.id) && (message.role === "user" || message.role === "assistant");
}

/**
 * Nearest user prompt strictly before/after `fromMessageId` in `messages`.
 * Returns null when `fromMessageId` is not present.
 */
export function findPromptBeyond(
  messages: Message[],
  fromMessageId: string,
  direction: PromptSeekDirection,
  filter: MessageNavigationFilter = "prompts",
): string | null {
  const from = messages.findIndex((message) => message.id === fromMessageId);
  if (from < 0) return null;
  if (direction === "previous") {
    for (let i = from - 1; i >= 0; i -= 1) {
      if (isNavigationTarget(messages[i], filter)) return messages[i].id ?? null;
    }
  } else {
    for (let i = from + 1; i < messages.length; i += 1) {
      if (isNavigationTarget(messages[i], filter)) return messages[i].id ?? null;
    }
  }
  return null;
}

/**
 * Find the next prompt in `direction`, paging history through `source` until
 * one appears or history runs out. Bot-only pages just continue the loop.
 */
export async function seekPrompt(
  source: PromptSeekSource,
  fromMessageId: string,
  direction: PromptSeekDirection,
  maxPages = PROMPT_SEEK_MAX_PAGES,
  filter: MessageNavigationFilter = "prompts",
): Promise<PromptSeekResult> {
  for (let pages = 0; ; pages += 1) {
    const messages = source.getMessages();
    if (!messages.some((message) => message.id === fromMessageId)) return { kind: "interrupted" };
    const found = findPromptBeyond(messages, fromMessageId, direction, filter);
    if (found) return { kind: "found", messageId: found };
    if (!source.hasMorePages(direction)) return { kind: "exhausted" };
    if (pages >= maxPages) return { kind: "interrupted" };
    const outcome = await source.loadPage(direction);
    if (outcome === "failed") return { kind: "failed" };
    if (outcome === "busy" || outcome === "stale") return { kind: "interrupted" };
    if (outcome === "exhausted") return { kind: "exhausted" };
  }
}

/**
 * Ownership of the one in-flight seek (TASK-1635 r1 B1). Any new navigation
 * intent (a local jump, the opposite direction, follow-latest) supersedes it,
 * so a late page can never yank the view back. A repeat press in the
 * direction already seeking coalesces into the running seek.
 */
export class PromptSeekOwner {
  private generation = 0;
  private active: { generation: number; direction: PromptSeekDirection } | null = null;

  /** Supersede whatever is running (new intent elsewhere). */
  cancel = () => {
    this.generation += 1;
    this.active = null;
  };

  /** Start a seek; null when one in `direction` is already running. */
  begin(direction: PromptSeekDirection) {
    if (this.active?.direction === direction) return null;
    this.cancel();
    const generation = this.generation;
    this.active = { generation, direction };
    const isCurrent = () => generation === this.generation;
    return {
      isCurrent,
      finish: () => { if (isCurrent()) this.active = null; },
    };
  }
}
