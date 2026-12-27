"use client";

/**
 * The one AskUserQuestion picker (TASK-4067). Every surface that can answer a
 * question uses it, so they all look, behave and submit the same:
 *
 *   QuestionForm - the options in place (Relay's question card)
 *   QuestionBar  - a one-line bar that opens the same options full screen
 *                  (above the composer, on Home, in tool cards)
 *
 * Answering moves the question from the pending store to the resolved one, so
 * hosts render the read-only record (`QuestionAnswers`) from there.
 */

import React, { useCallback, useMemo, useState } from "react";
import { Check, ChevronDown, ChevronUp, Loader2 } from "lucide-react";
import { useAppStore } from "@/lib/useAppStore";
import { ViewportOverlay } from "@/lib/ui/ViewportOverlay";
import { getPalette } from "@/lib/botColorUtils";
import { useBots } from "@/lib/useBots";
import { BotChip } from "@/lib/bots/BotChip";
import { buildResponses, parseQuestions, type AskQuestion } from "./questionSchema";
import { useChatStreamActions } from "./stream/ChatStreamContext";
import { submitQuestionAnswer } from "./submitQuestionAnswer";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useChatStore, type PendingQuestion } from "./useChatStore";
import { useQuestionCountdown } from "./useQuestionCountdown";
import { useViewerAuthor } from "./useViewerAuthor";

export type OpenQuestion = Pick<PendingQuestion, "toolUseId" | "turnId" | "arguments" | "liveDeadline">;

function useQuestionPicker(question: OpenQuestion, botId: string) {
  const clearPendingQuestion = useChatStore((s) => s.clearPendingQuestion);
  const setResolvedQuestion = useChatStore((s) => s.setResolvedQuestion);
  const userId = useAppStore((s) => s.selectedUser) || null;
  const viewerAuthor = useViewerAuthor(userId);
  const chatStream = useChatStreamActions(); // actions only: no per-token re-render (TASK-1339)
  const questions = useMemo(() => parseQuestions(question.arguments), [question.arguments]);

  const [picks, setPicks] = useState<Record<number, Set<string>>>({});
  const [freeText, setFreeText] = useState<Record<number, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const togglePick = useCallback((index: number, label: string, multi: boolean) => {
    setPicks((prev) => {
      const wasPicked = prev[index]?.has(label) ?? false;
      const next = new Set(multi ? prev[index] : []);
      if (wasPicked) next.delete(label);
      else next.add(label);
      return { ...prev, [index]: next };
    });
  }, []);
  const type = useCallback((index: number, text: string) => {
    setFreeText((prev) => ({ ...prev, [index]: text }));
  }, []);

  const hasAnswer = Object.values(picks).some((s) => s.size > 0)
    || Object.values(freeText).some((s) => s.trim().length > 0);

  const submit = async (skip: boolean) => {
    if (submitting || (!skip && !hasAnswer)) return;
    setError(null);
    setSubmitting(true);
    const responses = skip ? [] : buildResponses(questions, picks, freeText);
    try {
      const { answer } = await submitQuestionAnswer({
        questionId: question.toolUseId, botId, userId, responses, dismiss: skip, chatStream, viewerAuthor,
      });
      // Resolved first, so no host sees a question that is neither open nor closed.
      setResolvedQuestion(botId, {
        toolUseId: question.toolUseId,
        turnId: question.turnId ?? null,
        status: skip ? "skipped" : "answered",
        arguments: question.arguments ?? null,
        answer: skip ? null : answer,
        answerJson: skip ? null : responses,
      });
      clearPendingQuestion(botId, { toolUseId: question.toolUseId });
    } catch (err) {
      setError((err as Error).message || "Failed to send answer");
      setSubmitting(false);
    }
  };

  return { questions, picks, freeText, togglePick, type, submitting, error, hasAnswer, submit };
}

type Picker = ReturnType<typeof useQuestionPicker>;

function QuestionFields({ picker, large = false }: { picker: Picker; large?: boolean }) {
  return <>{picker.questions.map((q, index) => {
    const multi = q.multiSelect === true;
    return (
      <section key={index} className="space-y-4">
        <div className="space-y-2.5">
          {q.header && (
            <span className="inline-block rounded-full border border-amber-400/20 bg-amber-500/12 px-2.5 py-1 text-caption font-semibold uppercase tracking-[0.16em] text-amber-100/85">
              {q.header}
            </span>
          )}
          <p className={`break-words font-medium text-white/95 ${large ? "text-title leading-[1.55]" : "text-reading leading-normal"}`}>
            {q.question}
          </p>
          {multi && <p className="text-label text-white/60">Pick any that apply.</p>}
        </div>

        <div className="space-y-2.5" role={multi ? "group" : "radiogroup"} aria-label={q.question}>
          {q.options.map((opt) => {
            const picked = picker.picks[index]?.has(opt.label) ?? false;
            return (
              <button
                key={opt.label}
                type="button"
                role={multi ? "checkbox" : "radio"}
                aria-checked={picked}
                disabled={picker.submitting}
                onClick={() => picker.togglePick(index, opt.label, multi)}
                className={`w-full rounded-2xl border px-4 py-3.5 text-left transition-colors ${
                  picked
                    ? "border-amber-400/55 bg-amber-500/15"
                    : "border-white/10 bg-white/[0.03] hover:border-white/25 hover:bg-white/[0.06]"
                }`}
              >
                <span className="flex items-start gap-3">
                  <span
                    className={`mt-1 grid h-4 w-4 shrink-0 place-items-center border ${multi ? "rounded-[4px]" : "rounded-full"} ${
                      picked ? "border-amber-300 bg-amber-400 text-black" : "border-white/40"
                    }`}
                  >
                    {picked && <Check className="h-3 w-3" strokeWidth={3} aria-hidden />}
                  </span>
                  <span className="min-w-0 break-words">
                    <span className={`text-reading font-semibold ${picked ? "text-amber-100" : "text-white/90"}`}>
                      {opt.label}
                    </span>
                    {opt.description && (
                      <span className="mt-1 block text-body leading-[1.55] text-white/60">{opt.description}</span>
                    )}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        <input
          type="text"
          value={picker.freeText[index] ?? ""}
          disabled={picker.submitting}
          onChange={(e) => picker.type(index, e.target.value)}
          placeholder="Or type a custom answer…"
          aria-label="Custom answer"
          className="w-full rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-reading text-white/90 placeholder:text-white/45 focus:border-amber-400/40 focus:outline-none"
        />
      </section>
    );
  })}</>;
}

function QuestionActions({ picker, className }: { picker: Picker; className: string }) {
  const { submitting, error, hasAnswer, submit } = picker;
  return (
    <div className={className}>
      {error
        ? <span role="alert" className="min-w-0 flex-1 text-label text-rose-300">{error}</span>
        : (
          <span className="min-w-0 flex-1 text-label text-white/60">
            {hasAnswer ? "Sends your answer and resumes the agent." : "Pick an option or type an answer."}
          </span>
        )}
      <div className="flex shrink-0 items-center gap-2.5">
        <button
          type="button"
          disabled={submitting}
          onClick={() => void submit(true)}
          className="touch-hit rounded-xl border border-white/10 px-4 py-2 text-body text-white/70 hover:border-white/25 hover:bg-white/[0.06] hover:text-white/90 disabled:opacity-50"
        >
          Skip
        </button>
        <button
          type="button"
          disabled={!hasAnswer || submitting}
          onClick={() => void submit(false)}
          className="touch-hit inline-flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-2 text-body font-semibold text-amber-100 transition-colors hover:bg-amber-500/25 disabled:opacity-40"
        >
          {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
          {submitting ? "Sending…" : "Send answer"}
        </button>
      </div>
    </div>
  );
}

/** Cmd/Ctrl+Enter anywhere in the picker sends the answer. */
function sendOnModEnter(picker: Picker) {
  return (event: React.KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    void picker.submit(false);
  };
}

const UNREADABLE = "This question couldn't be read, so it can't be answered here.";

/** The picker in place, for a card that is about the question. */
export function QuestionForm({ question, botId }: { question: OpenQuestion; botId: string }) {
  const picker = useQuestionPicker(question, botId);
  if (!picker.questions.length) return <p className="text-label text-white/60">{UNREADABLE}</p>;
  return (
    <div className="space-y-8" onKeyDown={sendOnModEnter(picker)}>
      <QuestionFields picker={picker} />
      <QuestionActions picker={picker} className="-mt-4 flex flex-wrap items-center justify-between gap-3" />
    </div>
  );
}

function optionCount(questions: AskQuestion[]): string {
  const total = questions.reduce((n, q) => n + q.options.length, 0);
  return `${total} option${total === 1 ? "" : "s"}`;
}

/** A host card may itself react to clicks and Enter/Space. React events bubble
 *  out of the full-screen portal too, so the picker keeps them to itself;
 *  Escape passes, because the overlay's own window listener needs it. */
const contain = {
  onClick: (event: React.MouseEvent) => event.stopPropagation(),
  onKeyDown: (event: React.KeyboardEvent) => { if (event.key !== "Escape") event.stopPropagation(); },
};

/** One-line bar; tapping it opens the picker full screen. Minimizing keeps the
 *  draft, so the user can go back and read the transcript first. */
export function QuestionBar({ question, botId }: { question: OpenQuestion; botId: string }) {
  const picker = useQuestionPicker(question, botId);
  const countdown = useQuestionCountdown(question.liveDeadline);
  const [open, setOpen] = useState(false);
  const { bots } = useBots();
  const colorMap = useBotColors();
  const bot = useMemo(() => bots.find((b) => b.slug === botId), [bots, botId]);
  const palette = getPalette(colorMap, bot?.color);
  const botName = bot?.name || botId;

  if (!picker.questions.length) {
    return (
      <div className="rounded-xl border border-amber-400/25 bg-amber-500/[0.08] px-3.5 py-2.5 text-label text-amber-100">
        {UNREADABLE}
      </div>
    );
  }

  return (
    <div {...contain} className="@container">
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="flex min-h-[46px] w-full items-center gap-2.5 rounded-xl border border-amber-400/25 bg-amber-500/[0.08] px-3.5 py-2.5 text-left transition-colors hover:bg-amber-500/[0.14] active:bg-amber-500/[0.18]"
      >
        {/* The cap sits outside the chip, whose own full-width limit would win over it. */}
        <span className="flex min-w-0 max-w-[35%] shrink-0 @xl:max-w-[45%]">
          <BotChip name={botName} palette={palette} avatar={bot?.avatar} size="xs" variant="plain" truncateName />
        </span>
        {/* A narrow bar has no room for the bot, this word and the question itself. */}
        <span className="sr-only shrink-0 rounded-full border border-amber-400/25 bg-amber-500/12 text-caption font-semibold uppercase tracking-[0.14em] text-amber-100/90 @xl:not-sr-only @xl:inline-block @xl:px-1.5 @xl:py-0.5">
          Question
        </span>
        <span className="min-w-0 flex-1 truncate text-label text-white/80">{picker.questions[0].question}</span>
        <span className="shrink-0 text-caption text-white/70 tabular-nums">
          {countdown ? <><span className="hidden @xl:inline">waiting for your answer · </span>{countdown}</> : optionCount(picker.questions)}
        </span>
        <ChevronUp className="h-3.5 w-3.5 shrink-0 text-white/40" aria-hidden />
      </button>

      {open && (
        <ViewportOverlay
          onClose={() => setOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label={`Question from ${botName}`}
          onKeyDown={sendOnModEnter(picker)}
          className="fixed inset-0 z-50 flex flex-col bg-[linear-gradient(180deg,rgba(245,158,11,0.10),rgba(15,23,42,0.97)_16%,rgba(2,6,23,0.98)_100%)] backdrop-blur-md animate-slide-in-right [font-family:var(--font-ui)]"
        >
          <div className="flex shrink-0 items-center gap-2 border-b border-amber-400/12 px-3 py-4 sm:gap-3 sm:px-8">
            <BotChip name={botName} palette={palette} avatar={bot?.avatar} size="sm" variant="plain" className="shrink-0 text-label font-bold" />
            <span className="inline-block min-w-0 shrink truncate rounded-full border border-amber-400/25 bg-amber-500/12 px-2.5 py-1 text-caption font-semibold uppercase tracking-[0.18em] text-amber-100/90">
              {countdown ? `waiting for your answer · ${countdown}` : "Awaiting your answer"}
            </span>
            <span className="min-w-0 flex-1" />
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Minimize"
              className="touch-hit inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 text-label text-white/60 transition-colors hover:border-white/25 hover:bg-white/[0.06] hover:text-white/90 sm:px-3"
            >
              <ChevronDown className="h-4 w-4" aria-hidden />
              <span className="hidden sm:inline">Minimize</span>
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-5 py-7 sm:px-8">
            <div className="mx-auto w-full max-w-2xl space-y-8">
              <QuestionFields picker={picker} large />
            </div>
          </div>
          <div className="shrink-0 border-t border-white/10 bg-black/20 px-5 py-4 sm:px-8">
            <QuestionActions picker={picker} className="mx-auto flex w-full max-w-2xl items-center justify-between gap-3" />
          </div>
        </ViewportOverlay>
      )}
    </div>
  );
}
