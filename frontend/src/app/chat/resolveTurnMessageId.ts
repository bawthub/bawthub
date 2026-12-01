"use client";

import { useChatStore } from "./useChatStore";
import type { BotChatState } from "./useChatStore";

export interface ResolvedTurnMessage {
  /** The user-message bucket this turn's tool activity should land under. */
  umId: string;
  /** True iff `umId` matched a real user message already in the store (vs a
   *  best-effort fallback to a candidate id or the turn id itself). */
  matched: boolean;
  /** How many user messages are loaded for this bot. 0 means history isn't
   *  loaded yet, so a non-match is expected (multi-bot SSE / background bot),
   *  not an orphan worth warning about. */
  userMsgCount: number;
}

/**
 * TASK-936: turns whose bucket is fixed by an authoritative record (the approval
 * request's trigger). A user steer mid-turn makes later live events carry the
 * interrupt message id as `trigger_message_id`, while the approval, turn log
 * and history reply link keep the canonical source. Without the pin, those
 * events re-cache the turn onto the interrupt, the live commit replies to that
 * bucket, and the approval card (hosted on the source) vanishes until reload.
 * Turn ids are globally unique, so a bounded insertion-ordered map suffices.
 */
const pinnedTurnAnchors = new Map<string, string>();
const MAX_PINNED_TURNS = 200;

export function pinTurnAnchor(turnId: string, messageId: string): void {
  pinnedTurnAnchors.delete(turnId);
  pinnedTurnAnchors.set(turnId, messageId);
  if (pinnedTurnAnchors.size > MAX_PINNED_TURNS) {
    pinnedTurnAnchors.delete(pinnedTurnAnchors.keys().next().value as string);
  }
}

/**
 * Single source of truth for "which user-message bucket does this turn's tool
 * activity belong to."
 *
 * This chain used to be copy-pasted byte-for-byte inside both handleToolStart
 * and handleToolEnd, and a third copy was about to be added for the approval
 * gate. It is load-bearing routing — the rule MUST be identical everywhere or
 * a tool card lands in a different bucket depending on which event created it.
 * It lives here once now; change the routing rule in exactly one place.
 *
 * Pure resolution — does NOT persist the mapping. Use
 * `resolveAndCacheTurnMessageId` when you also want the turn→message mapping
 * cached (the streaming + approval handlers do, so later events for the same
 * turn keep landing on the same bucket after the HTTP stream clears its ids).
 */
export function resolveTurnUserMessageId(
  bs: BotChatState,
  turnId: string,
  triggerMessageId?: string | null,
): ResolvedTurnMessage {
  // trigger_message_id is server-authoritative and, after EPIC TASK-217, is a
  // canonical UUID that never changes for the life of the turn — so when it is
  // present it IS the bucket (the old "prefer whichever candidate matches a
  // loaded user message" preference existed only to recover from the
  // local-user-* -> server-UUID mid-turn swap, which no longer happens and was
  // removed in P3). The remaining candidate chain is the NO-trigger fallback:
  // a tool event may carry no trigger_message_id, and events can
  // arrive before this bot's history is loaded, so fall back through the cached
  // turn->message map and the live stream ids.
  const userMsgIds = new Set(
    bs.messages.filter((m) => m.role === "user" && m.id).map((m) => m.id as string),
  );
  const turnMapped = bs.turnToMessageId[turnId];
  const umId =
    pinnedTurnAnchors.get(turnId) ??
    triggerMessageId ??
    turnMapped ??
    bs.activeStreamMessageId ??
    bs.lastStreamUserMsgId ??
    turnId;
  return { umId, matched: userMsgIds.has(umId), userMsgCount: userMsgIds.size };
}

/**
 * Resolve the bucket and persist the turn→message mapping so subsequent events
 * for the same turn keep landing on the same bucket even after the HTTP stream
 * clears its active/last ids. Mirrors the cache-write the streaming handlers
 * did inline.
 */
export function resolveAndCacheTurnMessageId(
  botId: string,
  turnId: string,
  triggerMessageId?: string | null,
): ResolvedTurnMessage {
  const store = useChatStore.getState();
  const bs = store.getBotState(botId);
  const resolved = resolveTurnUserMessageId(bs, turnId, triggerMessageId);
  if (resolved.umId !== turnId && bs.turnToMessageId[turnId] !== resolved.umId) {
    store.setTurnMessageMapping(botId, turnId, resolved.umId);
  }
  return resolved;
}
