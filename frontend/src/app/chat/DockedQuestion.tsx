"use client";

/**
 * DockedQuestion (TASK-269 docked-picker revision)
 * ────────────────────────────────────────────────
 * Renders the LIVE, interactive AskUserQuestion picker in a bar docked just
 * above the composer — always on screen while a question is awaiting an answer.
 *
 * Why docked instead of inline: after a timeout the agent can stream an
 * acknowledgement in the asking turn, pushing an inline picker off-screen.
 * Docking keeps it reachable during both the live wait and later deferral.
 * Once answered/skipped it clears here; the transcript retains the ask.
 *
 * Collapsible UX: starts collapsed as a compact 1-line summary bar docked above
 * the composer (question text + option count, so context isn't lost). Tapping it
 * opens a FULLSCREEN takeover (fixed inset-0) with chat-bubble typography for
 * answering; Minimize drops back to the bar so the user can read the transcript.
 *
 * Driven purely off the `pendingQuestionsByBot` store — each awaiting row
 * carries its own question schema (`arguments`), so no message/activity lookup
 * is needed. Survives refresh because `usePendingQuestionsHydration` re-hydrates
 * awaiting rows from the server on mount.
 */

import React, { useCallback, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp, Loader2, X } from "lucide-react";
import { expiredQuestionIds } from "./questionExpiry";
import { useChatStore, type PendingQuestion } from "./useChatStore";
import { useChatStreamActions } from "./stream/ChatStreamContext";
import { submitQuestionAnswer } from "./submitQuestionAnswer";
import { useViewerAuthor } from "./useViewerAuthor";
import { useActiveBot } from "@/app/useSelectedBot";
import { useAppStore } from "@/app/useAppStore";
import { parseQuestions, buildResponses } from "./questionSchema";
import { useBots } from "@/lib/useBots";
import { BotChip } from "./BotChip";
import { useBotColors } from "./useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { useQuestionCountdown } from "./useQuestionCountdown";

// Same font stack the chat bubbles use (MessageList.tsx) so the question reads
// like the conversation, not like a dense form.
const CHAT_FONT =
  "[font-family:var(--font-ui)]";

function DockedQuestionRow({
  row,
  selectedBot,
  selectedUserId,
}: {
  row: PendingQuestion;
  selectedBot: string;
  selectedUserId: string | null;
}) {
  const clearPendingQuestion = useChatStore((s) => s.clearPendingQuestion);
  const setResolvedQuestion = useChatStore((s) => s.setResolvedQuestion);
  const chatStream = useChatStreamActions(); // actions only: no per-token re-render (TASK-1339)
  const viewerAuthor = useViewerAuthor(selectedUserId);

  // Bot identity for the chip
  const { bots } = useBots();
  const colorMap = useBotColors();
  const bot = useMemo(() => bots.find((b) => b.slug === selectedBot), [bots, selectedBot]);
  const palette = getPalette(colorMap, bot?.color);

  const questions = useMemo(() => parseQuestions(row.arguments), [row.arguments]);
  const questionId = row.toolUseId;
  const countdown = useQuestionCountdown(row.liveDeadline);

  const [picks, setPicks] = useState<Record<number, Set<string>>>({});
  const [freeText, setFreeText] = useState<Record<number, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Collapsed by default — lets users read the response first, tap to expand
  // when ready to answer. Desktop users can expand immediately.
  const [collapsed, setCollapsed] = useState(true);

  const togglePick = useCallback((qIdx: number, label: string, multi: boolean) => {
    setPicks((prev) => {
      const next = { ...prev };
      const current = new Set(next[qIdx] ?? []);
      if (multi) {
        if (current.has(label)) current.delete(label);
        else current.add(label);
      } else {
        if (current.has(label) && current.size === 1) current.clear();
        else {
          current.clear();
          current.add(label);
        }
      }
      next[qIdx] = current;
      return next;
    });
  }, []);

  const submit = useCallback(
    async (skip: boolean) => {
      if (submitting || !questionId) return;
      setError(null);
      setSubmitting(true);
      const responses = skip ? [] : buildResponses(questions, picks, freeText);
      try {
        const { answer } = await submitQuestionAnswer({
          questionId, botId: selectedBot, userId: selectedUserId ?? null, responses, dismiss: skip, chatStream, viewerAuthor,
        });
        clearPendingQuestion(selectedBot, { toolUseId: questionId });
        setResolvedQuestion(selectedBot, {
          toolUseId: questionId,
          turnId: row.turnId ?? null,
          status: skip ? "skipped" : "answered",
          arguments: row.arguments ?? null,
          answer: skip ? null : answer,
          answerJson: skip ? null : responses,
        });
      } catch (err) {
        setError((err as Error).message || "Failed to send answer");
        setSubmitting(false);
      }
    },
    [
      submitting,
      questionId,
      questions,
      picks,
      freeText,
      selectedBot,
      selectedUserId,
      viewerAuthor,
      clearPendingQuestion,
      setResolvedQuestion,
      chatStream,
      row,
    ],
  );

  if (!questions.length) return null;

  const anyAnswered =
    Object.values(picks).some((s) => s.size > 0) ||
    Object.values(freeText).some((s) => s.trim().length > 0);

  // Total option count across all questions for the collapsed summary.
  const totalOptions = questions.reduce((n, q) => n + q.options.length, 0);
  // Use the first question's header or text for the collapsed summary.
  const summaryText = questions[0]?.header || questions[0]?.question || "Question";

  // ── Collapsed: compact single-line bar ──────────────────────────────────
  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        className="flex w-full items-center gap-2.5 rounded-xl border border-amber-400/25 bg-amber-500/[0.08] px-3.5 py-2.5 text-left transition-colors hover:bg-amber-500/[0.14] active:bg-amber-500/[0.18]"
      >
        {/* Bot chip */}
        <BotChip
          name={bot?.name || selectedBot}
          palette={palette}
          avatar={bot?.avatar}
          size="xs"
          variant="plain"
          className="shrink-0"
        />
        <span className="inline-block shrink-0 rounded-full border border-amber-400/25 bg-amber-500/12 px-1.5 py-0.5 text-caption font-semibold uppercase tracking-[0.14em] text-amber-100/90">
          Question
        </span>
        <span className="min-w-0 flex-1 truncate text-label text-white/80">
          {summaryText}
        </span>
        <span className="shrink-0 text-caption text-white/70 tabular-nums">
          {countdown ? <><span className="hidden sm:inline">waiting for your answer · </span>{countdown}</> : `${totalOptions} option${totalOptions !== 1 ? "s" : ""}`}
        </span>
        <ChevronUp className="h-3.5 w-3.5 shrink-0 text-white/40" />
      </button>
    );
  }

  // ── Expanded: FULLSCREEN interactive picker ─────────────────────────────
  // A true full-viewport takeover (fixed inset-0) with chat-bubble typography,
  // so answering a question feels like part of the conversation rather than a
  // cramped docked form. Minimize (ChevronDown) drops back to the compact bar.
  //
  // PORTAL to document.body: the docked wrapper (and other chat ancestors) use
  // `backdrop-blur`, and an element with backdrop-filter establishes a containing
  // block for `position: fixed` descendants — which would trap this overlay
  // inside the tiny docked bar instead of the viewport. Portaling to body escapes
  // every such ancestor so `fixed inset-0` covers the real screen.
  return createPortal(
    <div
      className={`fixed inset-0 z-50 flex flex-col bg-[linear-gradient(180deg,rgba(245,158,11,0.10),rgba(15,23,42,0.97)_16%,rgba(2,6,23,0.98)_100%)] backdrop-blur-md animate-slide-in-right ${CHAT_FONT}`}
      role="dialog"
      aria-modal="true"
    >
      {/* Header — minimize back to the docked bar */}
      <div className="flex shrink-0 items-center gap-2 border-b border-amber-400/12 px-3 py-4 sm:gap-3 sm:px-8">
        {/* Bot chip */}
        <BotChip
          name={bot?.name || selectedBot}
          palette={palette}
          avatar={bot?.avatar}
          size="sm"
          variant="plain"
          className="shrink-0 text-label font-bold"
        />
        <span className="inline-block min-w-0 shrink truncate rounded-full border border-amber-400/25 bg-amber-500/12 px-2.5 py-1 text-caption font-semibold uppercase tracking-[0.18em] text-amber-100/90">
          {countdown ? `waiting for your answer · ${countdown}` : "Awaiting your answer"}
        </span>
        <span className="min-w-0 flex-1" />
        <button
          type="button"
          onClick={() => setCollapsed(true)}
          aria-label="Minimize"
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 text-label text-white/60 transition-colors hover:border-white/25 hover:bg-white/[0.06] hover:text-white/90 sm:px-3"
        >
          <ChevronDown className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">Minimize</span>
        </button>
      </div>

      {/* Scrollable body — centered reading column, chat-sized type */}
      <div className="flex-1 overflow-y-auto px-5 py-7 sm:px-8">
        <div className="mx-auto w-full max-w-2xl space-y-8">
          {questions.map((q, qIdx) => {
            const chosen = picks[qIdx] ?? new Set<string>();
            const multi = q.multiSelect === true;
            return (
              <section key={qIdx} className="space-y-4">
                <div className="space-y-2.5">
                  {q.header && (
                    <span className="inline-block rounded-full border border-amber-400/20 bg-amber-500/12 px-2.5 py-1 text-caption font-semibold uppercase tracking-[0.16em] text-amber-100/85">
                      {q.header}
                    </span>
                  )}
                  <p className="text-title font-medium leading-[1.55] text-white/95 [text-shadow:0_1px_0_rgba(0,0,0,0.35)]">
                    {q.question}
                  </p>
                  {multi && (
                    <p className="text-label italic text-white/45">Multi-select — pick any that apply.</p>
                  )}
                </div>

                <div className="space-y-2.5">
                  {q.options.map((opt) => {
                    const picked = chosen.has(opt.label);
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => togglePick(qIdx, opt.label, multi)}
                        className={`w-full rounded-2xl border px-4 py-3.5 text-left transition-colors ${
                          picked
                            ? "border-amber-400/55 bg-amber-500/15"
                            : "border-white/10 bg-white/[0.03] hover:border-white/25 hover:bg-white/[0.06]"
                        }`}
                      >
                        <div className="flex flex-wrap items-baseline gap-2">
                          <span className={`text-reading font-semibold ${picked ? "text-amber-100" : "text-white/90"}`}>
                            {opt.label}
                          </span>
                          {picked && (
                            <span className="text-caption uppercase tracking-wider text-amber-300/80">picked</span>
                          )}
                        </div>
                        {opt.description && (
                          <p className="mt-1 text-body leading-[1.55] text-white/55">
                            {opt.description}
                          </p>
                        )}
                      </button>
                    );
                  })}
                </div>

                <input
                  type="text"
                  value={freeText[qIdx] ?? ""}
                  onChange={(e) => setFreeText((prev) => ({ ...prev, [qIdx]: e.target.value }))}
                  placeholder="Or type a custom answer…"
                  className={`w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-reading text-white/90 placeholder:text-white/35 focus:border-amber-400/40 focus:outline-none ${CHAT_FONT}`}
                />
              </section>
            );
          })}
        </div>
      </div>

      {/* Footer with actions */}
      <div className="shrink-0 border-t border-white/10 bg-black/20 px-5 py-4 sm:px-8">
        <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-3">
          {error ? (
            <span className="min-w-0 flex-1 text-label text-rose-300/90">{error}</span>
          ) : (
            <span className="min-w-0 flex-1 text-label text-white/45">
              {anyAnswered ? "Sends your answer and resumes the agent." : "Pick an option or type an answer."}
            </span>
          )}
          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void submit(true)}
              className="rounded-xl border border-white/10 px-4 py-2 text-body text-white/70 hover:border-white/25 hover:bg-white/[0.06] hover:text-white/90 disabled:opacity-50"
            >
              Skip
            </button>
            <button
              type="button"
              disabled={!anyAnswered || submitting}
              onClick={() => void submit(false)}
              className="inline-flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-2 text-body font-semibold text-amber-100 transition-colors hover:bg-amber-500/25 disabled:opacity-40"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
              {submitting ? "Sending…" : "Send answer"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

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
  const selectedUserId = useAppStore((s) => s.selectedUser) || null;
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
            <DockedQuestionRow
              key={row.toolUseId}
              row={row}
              selectedBot={selectedBot}
              selectedUserId={selectedUserId}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
