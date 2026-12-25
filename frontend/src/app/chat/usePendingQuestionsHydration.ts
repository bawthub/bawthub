"use client";

/**
 * usePendingQuestionsHydration
 * ────────────────────────────
 * Fetches the current set of `awaiting` AskUserQuestion rows from
 * llm-bawt and reconciles them into the Zustand store keyed by bot.
 *
 * Why: the per-stream `tool.await_result` SSE chunk only reaches the tab
 * that initiated the turn, and the unified-stream `tool_await_result`
 * event is only seen by tabs connected at the moment the bridge paused.
 * A hard refresh, deep-link, or second-window-opened-later loses both —
 * the row remains answerable even if the live SDK wait has timed out.
 *
 * This hook closes that gap: on every selected-bot change it fetches
 * `/api/chat/pending-questions?botId=…` and writes the result into
 * `pendingQuestionsByBot[selectedBot]` via `resetPendingQuestions`, which
 * is also the canonical source the inline picker reads from.
 *
 * Cheap (one fetch per bot switch, plus one per app:resync, since a
 * reconnect or wake may have missed question events; TASK-3306).  No
 * revalidation interval — the live `tool_await_result` /
 * `tool_await_resolved` SSE events keep the store fresh between hydrations.
 */

import { useEffect } from "react";
import { onAppResync } from "./stream/appResync";
import { mergeQuestionSnapshot } from "./questionExpiry";
import {
  useChatStore,
  type PendingQuestion,
  type ResolvedQuestion,
} from "./useChatStore";

export interface PendingQuestionApiRow {
  tool_use_id: string;
  tool_name: string;
  bot_id: string;
  user_id: string;
  turn_id: string;
  trigger_message_id?: string | null;
  session_key?: string | null;
  arguments: unknown;
  status: string;
  answer?: string | null;
  answer_json?: Array<{ question_id?: string; selected?: string[]; other?: string }> | null;
  created_at?: string | null;
  answered_at?: string | null;
  live_deadline?: string | null;
}

interface PendingQuestionApiResponse {
  data?: PendingQuestionApiRow[];
}

/** Still answerable: parked after its turn, or held live inside it. */
export function isOpenQuestion(row: PendingQuestionApiRow): boolean {
  return row.status === "awaiting" || row.status === "awaiting_live";
}

export function rowToPending(row: PendingQuestionApiRow): PendingQuestion {
  return {
    toolUseId: row.tool_use_id,
    toolName: row.tool_name || "AskUserQuestion",
    arguments: row.arguments,
    turnId: row.turn_id ?? null,
    sessionKey: row.session_key ?? null,
    // Treat the server-side created_at as the receivedAt fallback so the
    // inline picker can show "asked X ago" affordances later if desired.
    receivedAt: row.created_at
      ? Date.parse(row.created_at) || Date.now()
      : Date.now(),
    liveDeadline: row.live_deadline ?? null,
  };
}

function rowToResolved(row: PendingQuestionApiRow): ResolvedQuestion {
  return {
    toolUseId: row.tool_use_id,
    turnId: row.turn_id ?? null,
    status: row.status,
    arguments: row.arguments,
    answer: row.answer ?? null,
    answerJson: Array.isArray(row.answer_json) ? row.answer_json : null,
  };
}

export function usePendingQuestionsHydration(
  selectedBot: string,
  selectedUserId: string | null,
) {
  const resetPendingQuestions = useChatStore((s) => s.resetPendingQuestions);
  const resetResolvedQuestions = useChatStore((s) => s.resetResolvedQuestions);

  useEffect(() => {
    if (!selectedBot) return;
    let cancelled = false;
    let latest = 0;

    const run = async () => {
      // TASK-3306: only the newest request applies, and it never undoes
      // stream events that land while it is in flight.
      const seq = ++latest;
      const before = useChatStore.getState();
      const start = {
        pending: before.pendingQuestionsByBot[selectedBot],
        resolved: before.resolvedQuestionsByBot[selectedBot],
      };
      const params = new URLSearchParams({
        botId: selectedBot,
        limit: "100",
        // Pull resolved rows too so the picker can render answered/skipped
        // questions read-only — and, crucially, tell a resolved question
        // apart from one whose awaiting row simply hasn't loaded yet.
        includeResolved: "true",
      });
      if (selectedUserId) params.set("userId", selectedUserId);
      try {
        const res = await fetch(
          `/api/chat/pending-questions?${params.toString()}`,
          { cache: "no-store" },
        );
        if (!res.ok) return;
        const payload = (await res.json().catch(() => null)) as
          | PendingQuestionApiResponse
          | null;
        if (cancelled || seq !== latest || !payload?.data) return;
        const valid = payload.data.filter(
          (r) => typeof r.tool_use_id === "string" && r.tool_use_id.length > 0,
        );
        const after = useChatStore.getState();
        const merged = mergeQuestionSnapshot(
          { pending: valid.filter(isOpenQuestion).map(rowToPending), resolved: valid.filter((r) => !isOpenQuestion(r)).map(rowToResolved) },
          start,
          { pending: after.pendingQuestionsByBot[selectedBot], resolved: after.resolvedQuestionsByBot[selectedBot] },
        );
        // Resolved first: a question that left the pending set is then
        // already known as answered or expired when the picker re-renders.
        resetResolvedQuestions(selectedBot, merged.resolved);
        resetPendingQuestions(selectedBot, merged.pending);
      } catch {
        // Best-effort; the live SSE events still keep the store in sync.
      }
    };

    void run();
    const offResync = onAppResync(() => void run());

    return () => {
      cancelled = true;
      offResync();
    };
  }, [selectedBot, selectedUserId, resetPendingQuestions, resetResolvedQuestions]);
}
