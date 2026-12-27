"use client";

/**
 * The body of an AskUserQuestion tool card (Relay turn cards, sub-agent work,
 * turn logs). While the question is open it shows the shared bar, which opens
 * the full-screen picker; once closed, the same record chat shows.
 *
 *   matching open row in the store ────────→ QuestionBar
 *   resolved row, or a recorded result ────→ QuestionAnswers
 *   neither ───────────────────────────────→ "no longer awaiting an answer"
 */

import React from "react";
import { toolCallFailed, type ToolActivityCall } from "./activity/agentActivity";
import { useChatPaneBot } from "./chatPaneBot";
import { QuestionAnswers, type ClosedQuestion } from "./InlineQuestion";
import { QuestionBar } from "./QuestionPicker";
import { pendingQuestionForCall, questionForCall } from "./questionResolution";
import { answersFromText, parseQuestions } from "./questionSchema";
import { EmptyToolResponse, ToolResponse } from "./toolResults/ToolRequestResponse";
import { ToolBodyFooter, ToolResultFrame } from "./toolResults/ToolResultParts";
import { useChatStore } from "./useChatStore";

// What the bridge records for a question the user closed without answering.
const SKIPPED_RESULT = /^\[(Question dismissed by user|The user did not answer this form)/;

const LEFT_RESULT = /^\[The user started a new chat instead of answering this form/;

/** How the call's own result says the question closed; a turn log has no other source. */
function closedByResult(call: ToolActivityCall): ClosedQuestion | null {
  const result = typeof call.result === "string" ? call.result : "";
  if (SKIPPED_RESULT.test(result)) return { status: "skipped", arguments: call.arguments, answer: null, answerJson: null };
  if (LEFT_RESULT.test(result)) return { status: "unanswered", arguments: call.arguments, answer: null, answerJson: null };
  if (toolCallFailed(call)) return null;
  const answerJson = answersFromText(parseQuestions(call.arguments), result);
  return answerJson && { status: "answered", arguments: call.arguments, answer: null, answerJson };
}

export function AskUserQuestionInline({ call }: { call: ToolActivityCall }) {
  const botId = useChatPaneBot() ?? "";
  const pending = useChatStore((s) => pendingQuestionForCall(call, s.pendingQuestionsByBot[botId]));
  const resolved = useChatStore((s) => questionForCall(call, s.resolvedQuestionsByBot[botId], false));
  // Hydration can supply the request before the activity call has its arguments.
  const requestArguments = pending?.arguments ?? resolved?.arguments ?? call.arguments;
  const closed = resolved ? { ...resolved, arguments: requestArguments } : closedByResult(call);
  const result = typeof call.result === "string" ? call.result.trim() : "";

  let response: React.ReactNode;
  if (pending) {
    response = <p className="text-caption text-white/60">No response yet</p>;
  } else if (closed && parseQuestions(closed.arguments).length) {
    response = <QuestionAnswers question={closed} />;
  } else if (result) {
    response = (
      <pre className={`whitespace-pre-wrap font-sans text-caption leading-snug ${toolCallFailed(call) ? "text-rose-100/90" : "text-white/75"}`}>
        {result}
      </pre>
    );
  } else {
    response = (
      <>
        <EmptyToolResponse call={call} />
        <p className="text-caption text-white/60">This question is no longer awaiting an answer.</p>
      </>
    );
  }

  return (
    <ToolResultFrame>
      {/* The question is request content, so its control stays out of the response. */}
      {pending && <QuestionBar key={pending.toolUseId} question={pending} botId={botId} />}
      <ToolResponse call={call}>{response}</ToolResponse>
      <ToolBodyFooter args={call.arguments} requestArgs={requestArguments} result={call.result} />
    </ToolResultFrame>
  );
}
