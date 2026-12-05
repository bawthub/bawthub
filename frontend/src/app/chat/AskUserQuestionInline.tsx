"use client";

/**
 * AskUserQuestionInline
 * ─────────────────────
 * First-class inline render of the Claude Agent SDK's built-in
 * `AskUserQuestion` tool — replaces the floating `AskUserQuestionPopup`.
 *
 * Renders inside the assistant message's `ClaudeToolCallCard` body, so the
 * picker lives exactly where the agent asked.  Survives refresh because
 * `usePendingQuestionsHydration` re-hydrates open rows from the server on
 * mount, and the unified-stream `tool_await_resolved` event keeps every
 * other open tab in sync.
 *
 * State machine the body renders:
 *
 *   ┌──── matching pending row in store (status=awaiting) ───→ PICKER
 *   ├──── activity carries a tool_result string ─────────────→ ANSWERED (read-only echo)
 *   └──── no row + no result on a closed turn ───────────────→ EXPIRED (abandoned)
 *
 * Matching strategy:
 *   1. Prefer call.toolUseId when present (set from tool.await_result /
 *      hydration).
 *   2. Otherwise look up any awaiting row in the bucket whose turn_id matches
 *      call.turnId — there can only be one awaiting AskUserQuestion per turn
 *      because the SDK is blocked.
 */

import React, { useCallback, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { useChatStore, type PendingQuestion } from "./useChatStore";
import { toolCallFailed, type ToolActivityCall } from "./activity/agentActivity";
import { EmptyToolResponse, ToolResponse } from "./toolResults/ToolRequestResponse";
import { ToolBodyFooter, ToolResultFrame } from "./toolResults/ToolResultParts";
import { chatDebug } from "./chatDebug";
import { useChatPaneBot } from "./chatPaneBot";
import { useAppStore } from "@/app/useAppStore";
import { useChatStreamActions } from "./stream/ChatStreamContext";
import { submitQuestionAnswer, type QuestionResponse } from "./submitQuestionAnswer";
import { useViewerAuthor } from "./useViewerAuthor";

interface AskUserQuestionOption {
  label: string;
  description?: string;
}

interface AskUserQuestion {
  question: string;
  header?: string;
  options: AskUserQuestionOption[];
  multiSelect?: boolean;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function parseQuestions(args: unknown): AskUserQuestion[] {
  let value: unknown = args;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  const rec = asRecord(value);
  const list = rec?.questions;
  if (!Array.isArray(list)) return [];
  const out: AskUserQuestion[] = [];
  for (const item of list) {
    const q = asRecord(item);
    if (!q) continue;
    const question = typeof q.question === "string" ? q.question : "";
    if (!question) continue;
    const opts: AskUserQuestionOption[] = [];
    if (Array.isArray(q.options)) {
      for (const o of q.options) {
        const or = asRecord(o);
        if (!or) continue;
        const label = typeof or.label === "string" ? or.label : "";
        if (!label) continue;
        const description =
          typeof or.description === "string" ? or.description : undefined;
        opts.push({ label, description });
      }
    }
    out.push({
      question,
      header: typeof q.header === "string" ? q.header : undefined,
      options: opts,
      multiSelect: q.multiSelect === true,
    });
  }
  return out;
}

function formatAnswer(
  questions: AskUserQuestion[],
  picks: Record<number, Set<string>>,
  freeText: Record<number, string>,
): string {
  const lines: string[] = [];
  questions.forEach((q, i) => {
    const chosen = Array.from(picks[i] ?? []);
    const free = (freeText[i] ?? "").trim();
    const parts: string[] = [];
    if (chosen.length) parts.push(chosen.join(", "));
    if (free) parts.push(free);
    lines.push(`Q: ${q.question}`);
    lines.push(`A: ${parts.length ? parts.join(" — ") : "(no answer)"}`);
    lines.push("");
  });
  return lines.join("\n").trimEnd();
}

/** Walk the pending bucket and pick the entry that matches this activity
 *  call.  Prefers toolUseId; falls back to turn-scoped match by name. */
function findPendingForCall(
  bucket: Record<string, PendingQuestion> | undefined,
  call: ToolActivityCall,
): PendingQuestion | null {
  if (!bucket) return null;
  if (call.toolUseId && bucket[call.toolUseId]) return bucket[call.toolUseId];
  // Fall back to turn-scoped match.  More than one awaiting AskUserQuestion
  // per turn would be a bridge bug, so we just take the first hit.
  for (const q of Object.values(bucket)) {
    if (q.turnId && q.turnId === call.turnId) return q;
  }
  return null;
}

export function AskUserQuestionInline({ call }: { call: ToolActivityCall }) {
  const selectedBot = useChatPaneBot() ?? "";
  const bucket = useChatStore((s) => s.pendingQuestionsByBot[selectedBot]);
  const pending = findPendingForCall(bucket, call);
  const questionKey = pending?.toolUseId ?? call.toolUseId ?? call.key;
  return <QuestionBody key={questionKey} call={call} />;
}

function QuestionBody({ call }: { call: ToolActivityCall }) {
  // The tool-call card system doesn't thread bot/user identity through to
  // body renderers, so we read them from the same global hooks ChatUI uses.
  // Falling back to an empty string keeps the picker inert (no pending row
  // can possibly match) when the chat module is rendered outside the
  // /chat/[bot]/ route — defensive rather than throwing.
  const selectedBot = useChatPaneBot() ?? "";
  const selectedUserId = useAppStore((s) => s.selectedUser) || null;
  const viewerAuthor = useViewerAuthor(selectedUserId);
  const bucket = useChatStore(
    (s) => s.pendingQuestionsByBot[selectedBot],
  );
  const clearPendingQuestion = useChatStore((s) => s.clearPendingQuestion);
  const chatStream = useChatStreamActions(); // actions only: no per-token re-render (TASK-1339)
  // Optimistic answered echo for the live session (the picker clears on
  // submit; on reload the answered state comes from turn-log hydration).
  const [answeredText, setAnsweredText] = useState<string | null>(null);
  // Hydration can supply the request before the activity call has its arguments.
  // Keep that original request when a successful answer clears the pending row.
  const [answeredArguments, setAnsweredArguments] = useState<unknown>(undefined);

  const pending = useMemo(
    () => findPendingForCall(bucket, call),
    [bucket, call],
  );
  const questions = useMemo<AskUserQuestion[]>(
    () => parseQuestions(pending?.arguments ?? call.arguments),
    [pending, call.arguments],
  );

  const [picks, setPicks] = useState<Record<number, Set<string>>>({});
  const [freeText, setFreeText] = useState<Record<number, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);


  const togglePick = useCallback(
    (qIdx: number, label: string, multi: boolean) => {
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
    },
    [],
  );

  // The endpoint records the answer and decides whether the held SDK turn
  // receives it live or this tab must dispatch a continuation turn.
  const dispatch = useCallback(
    async (responses: QuestionResponse[], dismiss = false) => {
      if (!pending || submitting) return;
      setError(null);
      setSubmitting(true);
      const questionId = pending.toolUseId;
      try {
        chatDebug("tool", selectedBot, { action: dismiss ? "dismiss" : "answer", toolUseId: questionId });
        const { answer } = await submitQuestionAnswer({
          questionId, botId: selectedBot, userId: selectedUserId ?? null, responses, dismiss, chatStream, viewerAuthor,
        });
        setAnsweredArguments(pending.arguments ?? call.arguments);
        setAnsweredText(answer ?? "");
        // Clear the picker locally; the unified question_answered event clears
        // other tabs too.
        clearPendingQuestion(selectedBot, { toolUseId: questionId });
      } catch (err) {
        setError((err as Error).message || "Failed to send answer");
      } finally {
        setSubmitting(false);
      }
    },
    [pending, submitting, selectedBot, selectedUserId, viewerAuthor, clearPendingQuestion, chatStream, call.arguments],
  );

  const submitAnswer = useCallback(() => {
    const flat = formatAnswer(questions, picks, freeText);
    if (!flat) {
      setError("Pick an option or type a custom answer first.");
      return;
    }
    const responses = questions.map((q, i) => ({
      question_id: q.header || q.question,
      selected: Array.from(picks[i] ?? []),
      other: (freeText[i] ?? "").trim() || undefined,
    }));
    void dispatch(responses);
  }, [dispatch, questions, picks, freeText]);

  const skip = useCallback(() => {
    // Dismiss outright — resolve the question without sending anything back
    // to the agent (no continuation turn).
    void dispatch([], true);
  }, [dispatch]);

  const requestArguments = pending?.arguments ?? answeredArguments ?? call.arguments;
  const frame = (response?: React.ReactNode, picker?: React.ReactNode) => (
    <ToolResultFrame>
      {picker}
      <ToolResponse call={call}>{response}</ToolResponse>
      <ToolBodyFooter args={call.arguments} requestArgs={requestArguments} result={call.result} />
    </ToolResultFrame>
  );
  const noResponseYet = <p className="text-caption text-white/60">No response yet</p>;

  // -- Picker is shown when there's a live pending row. The questions are
  // request content, not a tool response: keep the controls outside that slot.
  if (pending) {
    const anyAnswered =
      Object.values(picks).some((s) => s.size > 0) ||
      Object.values(freeText).some((s) => s.trim().length > 0);

    if (!questions.length) {
      return frame(noResponseYet,
        <div className="rounded-lg border border-amber-400/25 bg-amber-500/[0.06] px-3 py-2 text-caption text-amber-100">
          Agent question payload could not be parsed.
        </div>,
      );
    }

    return frame(noResponseYet,
      <div className="space-y-4 rounded-xl border border-amber-400/30 bg-amber-500/[0.05] px-3.5 py-3">
        <div className="flex items-center gap-2">
          <span className="inline-block rounded bg-amber-500/15 px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wider text-amber-200/90">
            Awaiting your answer
          </span>
          <span className="text-caption text-white/45">
            the agent is waiting — answer anytime to continue
          </span>
        </div>

        {questions.map((q, qIdx) => {
          const chosen = picks[qIdx] ?? new Set<string>();
          const multi = q.multiSelect === true;
          return (
            <div key={qIdx} className="space-y-2">
              {q.header && (
                <span className="inline-block rounded bg-amber-500/15 px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wider text-amber-200/90">
                  {q.header}
                </span>
              )}
              <p className="text-reading leading-snug text-white/90">
                {q.question}
              </p>
              <div className="grid gap-1.5">
                {q.options.map((opt) => {
                  const picked = chosen.has(opt.label);
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => togglePick(qIdx, opt.label, multi)}
                      className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                        picked
                          ? "border-amber-400/55 bg-amber-500/15"
                          : "border-white/10 bg-white/[0.03] hover:border-white/25 hover:bg-white/[0.06]"
                      }`}
                    >
                      <div className="flex items-baseline gap-2">
                        <span
                          className={`text-label font-semibold ${
                            picked ? "text-amber-100" : "text-white/90"
                          }`}
                        >
                          {opt.label}
                        </span>
                        {picked && (
                          <span className="text-caption uppercase tracking-wider text-amber-300/80">
                            picked
                          </span>
                        )}
                      </div>
                      {opt.description && (
                        <p className="mt-0.5 text-caption leading-snug text-white/55">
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
                onChange={(e) =>
                  setFreeText((prev) => ({ ...prev, [qIdx]: e.target.value }))
                }
                placeholder="…or type a custom answer"
                className="w-full rounded-md border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-caption text-white/90 placeholder:text-white/35 focus:border-amber-400/40 focus:outline-none"
              />
              {multi && (
                <p className="text-caption italic text-white/40">
                  Multi-select — pick any that apply.
                </p>
              )}
            </div>
          );
        })}

        <div className="flex items-center justify-end gap-2 pt-1">
          <span className="mr-auto text-caption text-white/45">
            {error ? (
              <span className="text-rose-300/90">{error}</span>
            ) : anyAnswered ? (
              "Sends your answer and resumes the agent."
            ) : (
              "Pick an option or type a custom answer."
            )}
          </span>
          <button
            type="button"
            disabled={submitting}
            onClick={skip}
            className="rounded-md border border-white/10 px-3 py-1 text-caption text-white/70 hover:border-white/25 hover:bg-white/[0.06] hover:text-white/90 disabled:cursor-not-allowed disabled:opacity-50"
            title="Dismiss this question without answering."
          >
            Skip
          </button>
          <button
            type="button"
            disabled={!anyAnswered || submitting}
            onClick={submitAnswer}
            className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/40 bg-amber-500/15 px-3 py-1 text-caption font-semibold text-amber-100 transition-colors hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting && (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
            )}
            {submitting ? "Sending…" : "Send answer"}
          </button>
        </div>
      </div>
    );
  }

  // -- Already-answered: show the recorded answer.  Sources, in order:
  //    optimistic local echo (just answered this session), then the synthetic
  //    tool_result on the activity call if one is present.
  const result =
    answeredText ?? (typeof call.result === "string" ? call.result : "");
  if (result.trim()) {
    const failed = toolCallFailed(call);
    return frame(
      <div className={`rounded-lg border px-3 py-2 text-caption ${failed
        ? "border-rose-400/25 bg-rose-500/[0.04] text-rose-100/90"
        : "border-emerald-400/25 bg-emerald-500/[0.04] text-emerald-100/90"}`}>
        <div className="mb-1 text-caption font-semibold uppercase tracking-wider">
          {failed ? "Question failed" : "You answered"}
        </div>
        <pre className="whitespace-pre-wrap font-sans text-caption leading-snug">
          {result}
        </pre>
      </div>
    );
  }

  // -- No live pending row and no recorded answer here → it was answered
  //    elsewhere (another tab / a continuation already ran) or dropped.  In
  //    the deferred model questions no longer expire when the turn ends, so
  //    this is just "not actionable from this card".
  return frame(
    <>
      <EmptyToolResponse call={call} />
      <div className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2 text-caption text-white/55 italic">
        This question is no longer awaiting an answer.
      </div>
    </>,
  );
}
