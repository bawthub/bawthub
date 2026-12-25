"use client";

/**
 * DockedQuestion (TASK-269 docked-picker revision)
 * ────────────────────────────────────────────────
 * The open question's bar, docked just above the composer (and on Home) so the
 * agent's follow-up text can't push it off-screen. The bar and its full-screen
 * picker are the shared `QuestionBar`; once answered or skipped it clears here
 * and the transcript keeps the record.
 *
 * Driven purely off the `pendingQuestionsByBot` store, which hydration refills
 * after a refresh.
 */

import React, { useMemo, useState } from "react";
import { X } from "lucide-react";
import { expiredQuestionIds } from "./questionExpiry";
import { QuestionBar } from "./QuestionPicker";
import { useChatStore, type PendingQuestion } from "./useChatStore";
import { useActiveBot } from "@/app/useSelectedBot";

/**
 * TASK-3306: a question that left this bot's pending set without being
 * answered or skipped (its turn ended, was cancelled or superseded) leaves a
 * plain "expired" line, until dismissed, a new question arrives or the bot
 * changes. Answers from this or another window never show it.
 */
function useExpiredQuestionNotice(botId: string, rows: PendingQuestion[]) {
  const resolved = useChatStore((s) => s.resolvedQuestionsByBot[botId]);
  const ids = rows.map((r) => r.toolUseId);
  const key = ids.join("\0");
  const [seen, setSeen] = useState({ botId, key, ids, expired: false });
  // Derived during render (React's "adjust state on prop change" pattern):
  // the set changed, so judge the questions that left it.
  if (seen.botId !== botId || seen.key !== key) {
    const expired = seen.botId === botId && ids.length === 0
      && expiredQuestionIds(seen.ids, new Set(ids), resolved).length > 0;
    setSeen({ botId, key, ids, expired });
  }
  const dismiss = () => setSeen((s) => ({ ...s, expired: false }));
  return seen.expired && seen.botId === botId && ids.length === 0 ? { dismiss } : null;
}

export default function DockedQuestion({ botId }: { botId?: string }) {
  // Pinned to an explicit bot for a split-view secondary pane; otherwise the
  // active (URL) bot. useActiveBot() is called unconditionally (hook rules).
  const routeBot = useActiveBot() ?? "";
  const selectedBot = botId ?? routeBot;
  const bucket = useChatStore((s) => s.pendingQuestionsByBot[selectedBot]);

  // All awaiting rows for this bot, oldest first (so the question asked earliest
  // is answered first). Usually a single row; multiple AskUserQuestion calls in
  // one turn stack here rather than getting lost.
  const rows = useMemo(
    () =>
      Object.values(bucket ?? {}).sort((a, b) => a.receivedAt - b.receivedAt),
    [bucket],
  );
  const expired = useExpiredQuestionNotice(selectedBot, rows);

  if (selectedBot && rows.length === 0 && expired) {
    return (
      <div className="shrink-0 px-3 pb-1.5 pt-1 text-center">
        <p role="status" className="inline-flex items-center gap-2 text-caption text-white/55">
          The question expired, so there's nothing left to answer.
          <button
            type="button"
            onClick={expired.dismiss}
            className="rounded px-1 text-white/45 hover:text-white/80"
            aria-label="Dismiss"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </p>
      </div>
    );
  }
  if (!selectedBot || rows.length === 0) return null;

  return (
    <div className="shrink-0 border-t border-amber-400/12 bg-[linear-gradient(180deg,rgba(15,23,42,0.82),rgba(15,23,42,0.96))] backdrop-blur-sm">
      <div className="mx-auto w-full max-w-5xl px-2 py-2 sm:px-4 sm:py-3">
        <div className="space-y-2">
          {rows.map((row) => (
            <QuestionBar key={row.toolUseId} question={row} botId={selectedBot} showBot />
          ))}
        </div>
      </div>
    </div>
  );
}
