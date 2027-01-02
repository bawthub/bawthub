/**
 * Turn-log backfill for the recent-history load.  Guarantees in-progress
 * turns (still "streaming" status, not yet flushed to /v1/history) and any
 * recent turns that history missed appear in the conversation, with partial
 * response text and a stable `${turn.id}-user` ID that the tool-call mapper
 * can join via turn_id prefix.  Also grafts changed files onto exact
 * assistant rows (history rows already carry model/usage/completion), and
 * full turn metadata onto legacy rows that predate assistant_message_id.
 *
 * Extracted verbatim from loadRecentHistory in ChatUI.tsx (TASK-193
 * phase 5); split out of useChatHistory.ts to respect the chat module's
 * max-lines budget.  Errors are swallowed exactly like the original
 * try/catch — mutations applied before a mid-flight throw are kept.
 */
import { useChatStore, type Message } from "../useChatStore";
import { fetchTurnLogs, type TurnLogRecord } from "../turnLogs";
import { mapTurnLogsToMessages } from "./turnLogMessages";
import { HISTORY_INITIAL_MAX_MESSAGES, TURN_LOG_FALLBACK_LIMIT } from "./constants";
import { isStoppedTurn } from "../turns/settleTurn";
import { addStoppedThoughtRows, type FetchTurnReasoning } from "./stoppedThoughtRows";
import { missingTurnLogs } from "./missingTurnLogs";
import { normalizePersistedUsage } from "./normalize";
import { isLiveVoiceLine } from "../narrator/narratorLine";
import { toEpochSeconds } from "@/lib/dates";

export interface TurnLogBackfillArgs {
  selectedBot: string;
  selectedUser: string;
  usedUserFilter: boolean;
  mappedMessages: Message[];
  nextHasMore: boolean;
  nextOldestTimestamp: number | null;
  /** False for selected threads: enrich exact visible rows, never synthesize rows. */
  synthesizeMissingMessages?: boolean;
  /** Test seam for the stopped-turn reasoning fetch. */
  fetchTurnReasoning?: FetchTurnReasoning;
}

interface TurnInfo {
  usage: TurnLogRecord["token_usage"] | null;
  model: string | null;
  changedFiles: NonNullable<TurnLogRecord["changed_files"]> | null;
  completedAt: string | null;
  stopped: boolean;
}

export type TurnLogBackfillResult = Pick<
  TurnLogBackfillArgs,
  "mappedMessages" | "nextHasMore" | "nextOldestTimestamp" | "usedUserFilter"
> & {
  /** The bot's recent turns as read here for `selectedUser`; null when that read failed or was not narrowed to them. */
  recentTurns: TurnLogRecord[] | null;
};

export async function backfillFromTurnLogs(
  args: TurnLogBackfillArgs,
): Promise<TurnLogBackfillResult> {
  const { selectedBot, selectedUser, synthesizeMissingMessages = true } = args;
  let { mappedMessages, nextHasMore, nextOldestTimestamp, usedUserFilter } = args;
  let recentTurns: TurnLogRecord[] | null = null;
  try {
    const turnLogParams = new URLSearchParams({
      bot_id: selectedBot,
      limit: String(TURN_LOG_FALLBACK_LIMIT),
    });
    if (usedUserFilter && selectedUser) {
      turnLogParams.set("user_id", selectedUser);
    }

    let turns = await fetchTurnLogs(turnLogParams);
    if (usedUserFilter || !selectedUser) recentTurns = turns;
    if (!turns && selectedUser) {
      const fallbackTurnLogParams = new URLSearchParams({
        bot_id: selectedBot,
        limit: String(TURN_LOG_FALLBACK_LIMIT),
      });
      turns = await fetchTurnLogs(fallbackTurnLogParams);
      if (turns) usedUserFilter = false;
    }

    if (turns) {
      const turnLogMessages = synthesizeMissingMessages
        ? await mapTurnLogsToMessages(
          missingTurnLogs(turns, mappedMessages, useChatStore.getState().getBotState(selectedBot).messages),
          { botId: selectedBot, userId: selectedUser },
        )
        : [];

      // Graft turn metadata onto the exact assistant UUID. Concurrent prompts
      // make transcript adjacency meaningless; assistant_message_id is the
      // canonical edge. Rows predating that field retain a legacy adjacency
      // fallback, but new rows never guess.
      const infoByAssistantId = new Map<string, TurnInfo & { triggerMessageId: string }>();
      const legacyInfoByTriggerId = new Map<string, TurnInfo>();
      for (const turn of turns) {
        if (!turn.trigger_message_id) continue;
        // The turn log exposes snapshots as soon as files change. Only attach
        // them to the final assistant card after the turn actually ends; during
        // a mobile reconnect they belong to the live changed-files dock instead.
        const changedFiles =
          turn.ended_at && turn.changed_files && turn.changed_files.files.length > 0
            ? turn.changed_files : null;
        const info: TurnInfo = {
          usage: normalizePersistedUsage(turn.token_usage),
          model: turn.model ?? null,
          changedFiles,
          completedAt: turn.ended_at ?? null,
          stopped: !!turn.ended_at && isStoppedTurn(turn),
        };
        if (turn.assistant_message_id) {
          infoByAssistantId.set(turn.assistant_message_id, {
            triggerMessageId: turn.trigger_message_id,
            ...info,
          });
        } else {
          legacyInfoByTriggerId.set(turn.trigger_message_id, info);
        }
      }
      if ((infoByAssistantId.size > 0 || legacyInfoByTriggerId.size > 0) && mappedMessages.length > 0) {
        mappedMessages = mappedMessages.map((message) => {
          if (message.role !== "assistant" || !message.id) return message;
          const exact = infoByAssistantId.get(message.id);
          if (!exact) return message;
          // Model, usage and completion time arrive on the history row itself
          // (same turn_logs join); only changed files still need this graft.
          return {
            ...message,
            replyToMessageId: exact.triggerMessageId,
            ...(exact.changedFiles && !message.changedFiles
              ? { changedFiles: exact.changedFiles }
              : {}),
            ...(exact.stopped ? { stopped: true } : {}),
          };
        });

        for (let index = 0; index < mappedMessages.length; index++) {
          const user = mappedMessages[index];
          if (user.role !== "user" || !user.id) continue;
          const legacy = legacyInfoByTriggerId.get(user.id);
          if (!legacy) continue;
          const assistantIndex = mappedMessages.findIndex(
            (candidate, candidateIndex) => candidateIndex > index && candidate.role === "assistant" && !isLiveVoiceLine(candidate.id),
          );
          if (assistantIndex < 0) continue;
          const assistant = mappedMessages[assistantIndex];
          mappedMessages[assistantIndex] = {
            ...assistant,
            replyToMessageId: assistant.replyToMessageId ?? user.id,
            ...(legacy.usage && !assistant.tokenUsage
              ? { tokenUsage: legacy.usage, model: assistant.model ?? legacy.model }
              : {}),
            ...(legacy.changedFiles && !assistant.changedFiles
              ? { changedFiles: legacy.changedFiles }
              : {}),
            ...(legacy.completedAt && !assistant.completedAt
              ? { completedAt: legacy.completedAt }
              : {}),
            ...(legacy.stopped ? { stopped: true } : {}),
          };
        }
      }

      // Exact-trigger anchored, so it runs in selected threads as well.
      mappedMessages = await addStoppedThoughtRows(mappedMessages, turns, args.fetchTurnReasoning);

      if (!synthesizeMissingMessages) {
        return { mappedMessages, nextHasMore, nextOldestTimestamp, usedUserFilter, recentTurns };
      }

      if (mappedMessages.length === 0) {
        // No history at all — turn-logs become the entire backlog, minus any
        // turn the live store already shows. A load under a browser-owned
        // stream (TASK-2034) must not add a running turn's partial assistant:
        // it would mark the live user row answered and retire its bubble.
        // Explicit loads clear the store first, so this filters nothing there.
        const storeMessages = useChatStore.getState().getBotState(selectedBot).messages;
        const liveIds = new Set(storeMessages.map((m) => m.id).filter(Boolean));
        const liveUserContents = new Set(storeMessages
          .filter((m) => m.role === "user" && typeof m.content === "string")
          .map((m) => (m.content as string).trim()));
        const skippedUserIds = new Set<string>();
        const backlog = turnLogMessages.filter((m) => {
          if (m.role === "user") {
            const txt = typeof m.content === "string" ? m.content.trim() : "";
            const known = (m.id && liveIds.has(m.id)) || (txt && liveUserContents.has(txt));
            if (known && m.id) skippedUserIds.add(m.id);
            return !known;
          }
          if (m.id && liveIds.has(m.id)) return false;
          const replyTo = m.replyToMessageId;
          return !(replyTo && (liveIds.has(replyTo) || skippedUserIds.has(replyTo)));
        });
        mappedMessages = backlog.slice(-HISTORY_INITIAL_MAX_MESSAGES);
        nextHasMore = false;
        nextOldestTimestamp = null;
      } else if (turnLogMessages.length > 0) {
        // Merge: append any turn-log entries whose user_prompt isn't
        // already represented in mappedMessages OR the live store.
        // Match by trigger_message_id first (the turn log carries the
        // real user-message id), then by exact user content since
        // trigger_message_id is null for legacy agent-backend rows.
        // This makes the recent in-flight turn visible above the
        // streaming bubble.
        //
        // The store check is load-bearing: a background sync can run
        // seconds into a live turn, when the optimistic user message
        // exists ONLY in the store because the /v1/history fetch races
        // the server-side persist of the user row.  Without it, this
        // block synthesized a `turn-<id>-user` duplicate
        // beside the optimistic row — orphaning the live stream's
        // InFlightBubble pairing (the streaming bubble vanished a
        // couple seconds into every agent turn) and mis-sorting the
        // final assistant commit ABOVE its own user message, leaving
        // tool cards as the visible tail of the conversation.
        const storeMessages = useChatStore.getState().getBotState(selectedBot).messages;
        const knownUserContents = new Set(
          [...mappedMessages, ...storeMessages]
            .filter((m) => m.role === "user" && typeof m.content === "string")
            .map((m) => (m.content as string).trim()),
        );
        const knownMessageIds = new Set<string>();
        for (const m of mappedMessages) if (m.id) knownMessageIds.add(m.id);
        for (const m of storeMessages) if (m.id) knownMessageIds.add(m.id);
        const triggerIdByTurnId = new Map<string, string>();
        for (const t of turns) {
          if (t.id && t.trigger_message_id) triggerIdByTurnId.set(t.id, t.trigger_message_id);
        }
        const merged = [...mappedMessages];
        // User rows this merge synthesized; an assistant row joins only these.
        const addedUserIds = new Set<string>();
        for (const tlMsg of turnLogMessages) {
          if (tlMsg.role === "user") {
            if (tlMsg.id && knownMessageIds.has(tlMsg.id)) continue;
            const turnPrefix = tlMsg.id?.replace(/-user$/, "");
            const triggerId = turnPrefix ? triggerIdByTurnId.get(turnPrefix) : undefined;
            if (triggerId && knownMessageIds.has(triggerId)) continue;
            const txt = (typeof tlMsg.content === "string" ? tlMsg.content : "").trim();
            if (txt && knownUserContents.has(txt)) continue;
            if (txt) knownUserContents.add(txt);
            merged.push(tlMsg);
            if (tlMsg.id) addedUserIds.add(tlMsg.id);
          } else if (tlMsg.role === "assistant") {
            // Only include the assistant if its paired user message was
            // synthesized above (canonical trigger id or legacy turn prefix).
            const turnPrefix = tlMsg.id?.replace(/-assistant$/, "");
            const hasUser = (tlMsg.replyToMessageId != null && addedUserIds.has(tlMsg.replyToMessageId)) ||
              [...addedUserIds].some((id) => id === `${turnPrefix}-user` || id.startsWith(`${turnPrefix}-`));
            if (hasUser) merged.push(tlMsg);
          }
        }
        // Re-sort so timestamps interleave correctly
        const loaded = new Set(mappedMessages);
        merged
          .sort((a, b) => {
            // History normalization stores numeric timestamps as epoch seconds,
            // while synthetic turn-log rows keep ISO strings. `new Date(number)`
            // interprets seconds as milliseconds (1970), which pushed canonical
            // enriched rows before every synthetic row and sliced their usage off.
            const ta = toEpochSeconds(a.timestamp) ?? 0;
            const tb = toEpochSeconds(b.timestamp) ?? 0;
            return ta - tb;
          });
        // The limit is for turn-log rows only. Every loaded message stays: a page
        // holds more than the limit when Narrator told its replies (TASK-4865).
        mappedMessages = merged.slice(Math.min(
          merged.findIndex((m) => loaded.has(m)),
          Math.max(0, merged.length - HISTORY_INITIAL_MAX_MESSAGES),
        ));
      }
    }
  } catch {
    // ignore turn-log backfill errors
  }
  return { mappedMessages, nextHasMore, nextOldestTimestamp, usedUserFilter, recentTurns };
}
