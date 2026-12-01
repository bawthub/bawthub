"use client";

/**
 * InlineQuestion (TASK-269, docked-picker revision)
 * ─────────────────────────────────────────────────
 * Renders READ-ONLY records of answered AskUserQuestion calls inline in the
 * chat stream. Interleaved turns place each record at its own chronological
 * slot inside AssistantTurn (via the turn model's `question` item), live and
 * committed alike; legacy turns without text offsets render them under the
 * triggering message instead.
 * While a question is still awaiting an answer the *interactive*
 * picker is rendered in the DOCKED bar above the composer
 * (`DockedQuestion.tsx`), never inline, so the agent's follow-up text in the
 * same turn can't push the live picker off-screen.
 *
 * Driven off each AskUserQuestion activity call (so the schema persists with
 * the message) plus the `pendingQuestionsByBot` /
 * `resolvedQuestionsByBot` stores (so it knows whether the question is still
 * awaiting vs. resolved).
 *
 *   ┌── matching awaiting row in store ──→ render NOTHING (docked picker owns it)
 *   ├── server-confirmed resolved ───────→ read-only "asked" record
 *   └── neither ─────────────────────────→ render NOTHING (in flight / not here)
 */

import React, { useMemo } from "react";
import { useChatStore } from "./useChatStore";
import { parseQuestions, type AskQuestion } from "./questionSchema";
import { questionForCall } from "./questionResolution";
import { isAskUserQuestionCall, toolReaderKey } from "./toolIdentity";
import type { ToolActivityCall } from "./activity/agentActivity";

/** Legacy layout: every ask on the turn, stacked under the triggering message. */
export default function InlineQuestion({ calls, selectedBot }: { calls: ToolActivityCall[]; selectedBot: string }) {
  const asks = calls.filter(isAskUserQuestionCall);
  return <>{asks.map((call) => (
    <QuestionRecord key={toolReaderKey(call)} askCall={call} selectedBot={selectedBot} allowTurnFallback={asks.length === 1} />
  ))}</>;
}

/** Outside a turn's gutter column, align the record with the bubble text. */
const legacyFrame = (record: React.ReactNode) => <div className="ml-12 mt-1.5 sm:ml-[52px]">{record}</div>;

/**
 * One question's read-only record. `frame` wraps it only when there is a record
 * to show, so a still-awaiting (docked) or unresolved question leaves no empty
 * layout row behind. `allowTurnFallback` must reflect the whole turn's ask count.
 */
export function QuestionRecord({ askCall, selectedBot, allowTurnFallback, callStats, frame = legacyFrame }: {
  askCall: ToolActivityCall;
  selectedBot: string;
  allowTurnFallback: boolean;
  callStats?: React.ReactNode;
  frame?: (record: React.ReactNode) => React.ReactNode;
}) {
  const bucket = useChatStore((s) => s.pendingQuestionsByBot[selectedBot]);
  const resolvedBucket = useChatStore((s) => s.resolvedQuestionsByBot[selectedBot]);
  const questions = useMemo(() => parseQuestions(askCall.arguments), [askCall.arguments]);

  const pending = useMemo(
    () => questionForCall(askCall, bucket, allowTurnFallback),
    [askCall, allowTurnFallback, bucket],
  );
  const resolved = useMemo(
    () => questionForCall(askCall, resolvedBucket, allowTurnFallback),
    [askCall, allowTurnFallback, resolvedBucket],
  );

  // Index the structured answer (`[{question_id, selected, other}]`) by the
  // same key the picker wrote (`header || question`), with positional fallback,
  // so each question can highlight exactly what the user picked.
  const responseFor = useMemo(() => {
    const byKey = new Map<string, { selected?: string[]; other?: string }>();
    const byIdx: Array<{ selected?: string[]; other?: string }> = [];
    (resolved?.answerJson ?? []).forEach((r) => {
      if (r.question_id) byKey.set(r.question_id, r);
      byIdx.push(r);
    });
    return (q: AskQuestion, idx: number) =>
      byKey.get(q.header || q.question) ?? byIdx[idx] ?? null;
  }, [resolved]);

  // Without the question schema there's nothing to render.
  if (!questions.length) return null;

  // Awaiting → the live interactive picker is rendered in the DOCKED bar above
  // the composer (DockedQuestion.tsx), NOT inline, so the agent's follow-up
  // text can't push it off-screen.  Inline we only ever show the read-only
  // record once the server confirms the question is resolved — never while a
  // live question's pending row is still in flight.
  if (pending) return null;
  if (!resolved) return null;

  const statusLabel = resolved.status === "skipped" ? "skipped" : "answered";

  return frame(
    <div className={callStats ? "@container/tool-card space-y-2" : "space-y-2"}>
      {questions.map((q, qIdx) => {
        const resp = responseFor(q, qIdx);
        const selected = new Set(resp?.selected ?? []);
        const other = (resp?.other ?? "").trim();
        return (
          <div key={qIdx} className="space-y-1.5">
            <div className="flex items-center gap-2">
              {q.header && (
                <span className="inline-block rounded bg-white/10 px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wider text-white/45">
                  {q.header}
                </span>
              )}
              <span className="text-caption uppercase tracking-wider text-white/30">{statusLabel}</span>
              {qIdx === 0 && callStats}
            </div>
            <p className="text-label leading-snug text-white/65">{q.question}</p>
            <div className="flex flex-wrap gap-1.5">
              {q.options.map((opt) => {
                const picked = selected.has(opt.label);
                return (
                  <span
                    key={opt.label}
                    className={`rounded-md border px-2.5 py-1 text-caption ${
                      picked
                        ? "border-emerald-400/40 bg-emerald-500/10 font-semibold text-emerald-100/90"
                        : "border-white/10 bg-white/[0.03] text-white/40"
                    }`}
                  >
                    {picked && <span className="mr-1 text-emerald-300/90">✓</span>}
                    {opt.label}
                  </span>
                );
              })}
              {other && (
                <span className="rounded-md border border-emerald-400/40 bg-emerald-500/10 px-2.5 py-1 text-caption font-semibold text-emerald-100/90">
                  <span className="mr-1 text-emerald-300/90">✓</span>
                  {other}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
