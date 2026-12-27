/**
 * Task dispatch orchestrator (TASK-702).
 *
 * Owns the end-to-end background dispatch flow so `server/routes/tasks.ts`
 * stays a thin coordinator: it validates input, records the activity, and
 * hands off here for the actual work.
 *
 * Steps per dispatch:
 *   1. Load the task + project context.
 *   2. Resolve the LLM origin (fallback and dispatch URL).
 *   3. Find/reuse the task's primary compatible session or open a
 *      non-activating one via llm-bawt (`activate=false`).
 *   4. Pre-generate the trigger user_message_id UUID.
 *   5. Persist a `DISPATCH` association `(session, turn)` via the shared
 *      association store BEFORE the completion request lands.
 *   6. Submit one durable delivery (`session_id` + `user_message_id`,
 *      prefer_steer=false); its acceptance is a receipt, and the agent
 *      PATCHes the task itself. A bot without durable agent turns (llm-bawt
 *      refuses with target_not_durable, writing nothing) gets one
 *      synchronous chat completion under the same identity instead.
 *   7. On a synchronous answer, mark the task REVIEW/FAILED and notify.
 *
 * Failure in the shared association store is logged but not fatal — matches
 * the TASK-701 posture where association is durable metadata that must not
 * silently block a chat turn.
 */

import { readImageLabels } from "@/lib/taskImageLabels";
import { randomUUID } from "node:crypto";
import { prisma } from "./prisma";
import * as taskStore from "./taskStore";
import { DISPATCH_ACTOR } from "./agentActivity";
import { TaskUpdateHandler, claims } from "./taskWrites/handler";
import type { ClaimedFrom } from "./taskWrites/claims";
import type { TaskStatusWrite } from "./taskWrites/status";
import type { DispatchMode } from "@/lib/wire/tasks";
import { resolveDispatchOrigin } from "./dispatchOrigin";
import {
  fetchPromptTemplate,
  renderTaskPromptTemplate,
} from "./taskPromptTemplate";
import { llmFetch } from "./llmFetch";
import { resolveLlmUrl } from "./llmUrl";
import { completedChatResponseText, isAmbiguousCompletionStatus, recordTaskDispatchChatFallback, submitTaskDispatchDelivery, taskDispatchAdmissionCurrent } from "./taskDispatchDelivery";
import { formatTaskAttachments } from "@/lib/taskAttachmentUrls";
import {
  resolveTaskDispatchSession,
  TaskDispatchSessionError,
} from "./taskDispatchSession";
import {
  TaskConversationStoreError,
  upsertTaskAssociation,
} from "./taskConversationStore";

export interface DispatchTaskInput {
  taskId: string;
  botId: string;
  userId: string;
  /** What the bot is asked to do; execute when absent. */
  mode?: DispatchMode;
  /** The sender's own words: extra instructions, or a review's feedback. */
  note?: string;
  /** What the claim replaced: a review's prompt reads it, and a start that fails puts it back. */
  before?: ClaimedFrom;
  /** Run in a new session instead of the task's own. */
  freshContext?: boolean;
  fallbackOrigin: string;
  /**
   * Captured dispatch-attempt UUID. Lifecycle, response and owner changes
   * invalidate it; embedding maintenance does not. Missing identities fail closed.
   */
  claimId?: string;
  /** Persist an exact ordinary queued ACK before the orchestrator returns. */
  onQueued?: (outcome: DispatchTaskOutcome) => Promise<void>;
  /** A chat bot's answer is being written; it can take minutes. */
  onAnswering?: () => void;
  /** Overrides for tests. */
  fetchImpl?: typeof fetch;
  resolveLlmUrlImpl?: () => Promise<string>;
  now?: () => Date;
}

export interface DispatchTaskOutcome {
  status: "reviewed" | "failed" | "queued" | "uncertain";
  sessionId: string | null;
  triggerMessageId: string | null;
  deliveryId?: string;
  reason?: string;
}

/** A chat bot writes its whole answer before replying. */
const CHAT_ANSWER_TIMEOUT_MS = 5 * 60_000;

/** The chat-bot fallback's synchronous OpenAI completion. */
type ChatCompletionResult = {
  choices?: Array<{ message?: { content?: string } }>;
};

export async function dispatchTaskToLlmBawt(
  input: DispatchTaskInput,
): Promise<DispatchTaskOutcome> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const resolveLlmUrlFn = input.resolveLlmUrlImpl ?? resolveLlmUrl;
  const fail = (taskId: string, reason: string, attribution: { sessionId?: string; triggerMessageId?: string } = {}): Promise<DispatchTaskOutcome> =>
    failDispatch(taskId, input.botId, input.claimId, reason, attribution, input.before);

  const task = await taskStore.getDispatchTask(input.taskId);
  if (!task) {
    return {
      status: "failed",
      sessionId: null,
      triggerMessageId: null,
      reason: "Task not found during dispatch",
    };
  }

  const mode = input.mode ?? "execute";
  // Never start a bot without its project's rules.
  let projectContext: string | undefined;
  try {
    projectContext = await projectContextOf(task);
  } catch (error) {
    return await fail(input.taskId, `Could not read the project's context: ${describe(error)}`);
  }

  let llmUrl: string;
  try {
    llmUrl = await resolveLlmUrlFn();
  } catch (error) {
    return await fail(input.taskId, `Could not resolve llm-bawt URL: ${describe(error)}`);
  }

  const origin = await resolveDispatchOrigin({
    llmUrl,
    fallbackOrigin: input.fallbackOrigin,
    fetchImpl,
  });

  // Session first: no session = no dispatch. The session must exist and be
  // safe to associate before we mint the trigger id / build the prompt.
  let sessionResolution;
  try {
    sessionResolution = await resolveTaskDispatchSession({
      taskId: input.taskId,
      botId: input.botId,
      userId: input.userId,
      llmUrl,
      fresh: input.freshContext,
      fetchImpl,
    });
  } catch (error) {
    const reason = error instanceof TaskDispatchSessionError
      ? `Task session unavailable (${error.code}): ${error.message}`
      : `Task session unavailable: ${describe(error)}`;
    return await fail(input.taskId, reason);
  }

  const triggerMessageId = input.claimId ?? randomUUID();

  // Persist the (session, turn) link BEFORE the completion request so a
  // crash mid-turn still leaves a durable pointer from the task to the
  // conversation it authored.
  try {
    await upsertTaskAssociation({
      taskRef: input.taskId,
      sessionId: sessionResolution.sessionId,
      botId: input.botId,
      userId: input.userId,
      source: "DISPATCH",
      // The next dispatch continues this thread, not the one it replaced.
      ...(input.freshContext || sessionResolution.replacesDeleted ? { makePrimary: true } : {}),
      turn: {
        triggerMessageId,
        source: "DISPATCH",
      },
    });
  } catch (error) {
    // Ownership conflicts are a real bug — the resolver returned a session
    // that a concurrent write bound to a different (bot,user). Refuse to
    // dispatch onto a mismatched thread rather than double-writing.
    if (
      error instanceof TaskConversationStoreError &&
      error.code === "ASSOCIATION_CONFLICT"
    ) {
      return await fail(
        input.taskId,
        `Task session association failed: ${describe(error)}`,
      );
    }
    // Any other association failure is logged as a warning; the LLM turn
    // can still run and the association layer can be repaired later.
    console.warn(
      "[dispatch] Failed to persist DISPATCH association (continuing without it):",
      error,
    );
  }

  const executionPrompt = await buildDispatchPrompt({
    mode, task: { ...task, ...input.before }, projectContext, note: input.note, origin, llmUrl, fetchImpl,
  });
  if (executionPrompt === null) {
    return await fail(input.taskId, `Could not load the ${PROMPT_KEYS[mode]} prompt from llm-bawt`);
  }
  const attribution = { sessionId: sessionResolution.sessionId, triggerMessageId };

  if (!(await taskDispatchAdmissionCurrent(input.taskId, input.botId, triggerMessageId))) {
    return await fail(input.taskId, "Dispatch claim expired or moved on before submission", attribution);
  }

  // Agent bots: one durable delivery into the task thread. Its acceptance is
  // a receipt, never a completed task; the agent PATCHes progress itself.
  const submission = await submitTaskDispatchDelivery(llmUrl, {
    botId: input.botId, userId: input.userId, triggerMessageId, message: executionPrompt,
    origin: mode === "plan" ? "plan" : "manual", sessionId: sessionResolution.sessionId, taskShortId: task.shortId,
    projectId: task.project?.id,
  }, { fetchImpl });
  if (submission.kind === "queued") {
    const queued: DispatchTaskOutcome = { status: "queued", ...attribution, deliveryId: submission.receipt.deliveryId };
    try {
      await input.onQueued?.(queued);
    } catch (error) {
      console.error(`[dispatch] Delivery ${queued.deliveryId} (trigger ${queued.triggerMessageId}) accepted but receipt persistence failed:`, error);
      return { ...queued, status: "uncertain", reason: "Delivery was accepted but its receipt could not be stored; inspect the delivery before retrying." };
    }
    return queued;
  }
  if (submission.kind === "uncertain") {
    return { status: "uncertain", ...attribution, reason: `${submission.reason}; inspect the exact turn before retrying.` };
  }
  if (submission.kind === "rejected") return await fail(input.taskId, submission.reason, attribution);

  // Chat bots have no durable agent turn (refused before admission, nothing
  // written): one synchronous OpenAI completion under the same trigger id.
  await recordTaskDispatchChatFallback(input.taskId, triggerMessageId);
  input.onAnswering?.();
  let response: Response;
  try {
    response = await llmFetch(null, `${llmUrl.replace(/\/+$/, "")}/v1/chat/completions`, {
      method: "POST",
      fetchImpl,
      timeoutMs: CHAT_ANSWER_TIMEOUT_MS,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content: executionPrompt }],
        bot_id: input.botId,
        user: input.userId,
        stream: false,
        augment_memory: false,
        include_summaries: false,
        session_id: sessionResolution.sessionId,
        user_message_id: triggerMessageId,
      }),
    });
  } catch (error) {
    // Once POST begins, a transport failure cannot tell us whether llm-bawt
    // accepted the request. Keep the claimed task and exact trigger identity
    // for reconciliation; failing it invites a second dispatch while the first
    // agent turn may already be running.
    return {
      status: "uncertain", sessionId: sessionResolution.sessionId, triggerMessageId,
      reason: `llm-bawt request outcome uncertain: ${describe(error)}; inspect the exact turn before retrying.`,
    };
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => "Unknown error");
    if (isAmbiguousCompletionStatus(response.status)) {
      return {
        status: "uncertain", sessionId: sessionResolution.sessionId, triggerMessageId,
        reason: `llm-bawt response (${response.status}) may follow acceptance: ${errText}; inspect the exact turn before retrying.`,
      };
    }
    return await fail(
      input.taskId,
      `llm-bawt error (${response.status}): ${errText}`,
      { sessionId: sessionResolution.sessionId, triggerMessageId },
    );
  }

  // HTTP acceptance is not an executed turn: only a 200 completion settles one.
  if (response.status !== 200) {
    return { status: "uncertain", ...attribution, reason: `Completion returned ${response.status}, not an answer; inspect the exact turn before retrying.` };
  }
  let result: ChatCompletionResult;
  try {
    result = (await response.json()) as ChatCompletionResult;
  } catch (error) {
    // Even an HTTP 200 may follow an executed non-agent turn. A lost/malformed
    // response is not evidence that no work ran, so never fail and auto-retry.
    return { status: "uncertain", ...attribution, reason: `Could not read completion response: ${describe(error)}; inspect the exact turn before retrying.` };
  }

  const botResponse = completedChatResponseText(result);
  if (!botResponse) return {
    status: "uncertain", ...attribution,
    reason: "Completion response lacks an answer; inspect the exact turn before retrying.",
  };
  await finishDispatchedTask(input.claimId, (claimId) => claims.dispatchFinish(input.taskId, input.botId, "REVIEW", botResponse, claimId));

  return {
    status: "reviewed",
    sessionId: sessionResolution.sessionId,
    triggerMessageId,
  };
}

/**
 * End a dispatched task only while its exact claim identity remains current.
 * UUID equality is independent of clocks and unrelated physical row updates.
 */
function finishDispatchedTask(claimId: string | undefined, write: (claimId: string) => TaskStatusWrite) {
  return TaskUpdateHandler.run(DISPATCH_ACTOR, async (ctx) => {
    // Fail closed for callers without the claim's identity; never infer ownership
    // from the current task, since an older attempt may share its bot/status.
    if (claimId?.trim()) await ctx.writeStatus(write(claimId));
  });
}

async function failDispatch(
  taskId: string,
  botId: string,
  claimId: string | undefined,
  reason: string,
  attribution: { sessionId?: string; triggerMessageId?: string } = {},
  before?: ClaimedFrom,
): Promise<DispatchTaskOutcome> {
  try {
    await finishDispatchedTask(claimId, (claim) => claims.dispatchNotStarted(taskId, botId, reason, claim, before));
  } catch (markError) {
    console.error(
      `[dispatch] Failed to settle task ${taskId} after a start that failed:`,
      markError,
    );
  }
  return {
    status: "failed",
    sessionId: attribution.sessionId ?? null,
    triggerMessageId: attribution.triggerMessageId ?? null,
    reason,
  };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type DispatchTask = NonNullable<Awaited<ReturnType<typeof taskStore.getDispatchTask>>>;
type PromptTask = Pick<DispatchTask, "shortId" | "title" | "description" | "project" | "imageUrls" | "steps">
  & Partial<Pick<DispatchTask, "imageLabels" | "status" | "priority" | "response">>;

const PROMPT_KEYS: Record<DispatchMode, string> = {
  execute: "agents.task_execution", plan: "agents.task_spec", review: "agents.review",
};
const SUMMARY_CHARS = 200;

/**
 * The task as each prompt sees it. A plan leaves out the steps it is about to
 * write. Feedback goes to a bot that already worked from the description, so
 * it carries a reminder of it instead of the whole text.
 */
function taskContext(mode: DispatchMode, task: PromptTask, origin: string, projectContext?: string): string {
  const description = task.description?.trim() ?? "";
  const review = mode === "review";
  return [
    `# ${task.shortId}: ${task.title}`,
    review ? `Status: ${task.status} | Priority: ${task.priority}` : description,
    task.project ? `Project: ${task.project.name}` : "",
    review && description
      ? `## Task Summary\n\n${description.slice(0, SUMMARY_CHARS)}${description.length > SUMMARY_CHARS ? "…" : ""}\n\n` +
        `Read the full description of ${task.shortId} with the task tools if you need it.`
      : "",
    task.project && projectContext?.trim() ? `## Project Context\n\n${projectContext.trim()}` : "",
    formatTaskAttachments(task.imageUrls, origin, readImageLabels(task.imageLabels)),
    mode !== "plan" && task.steps.length > 0
      ? `## Steps\n${task.steps
          .map((s) => `- [${s.status === "COMPLETED" ? "x" : " "}] ${s.title} (${s.type})  [id: ${s.id}]`)
          .join("\n")}`
      : "",
  ].filter(Boolean).join("\n\n");
}

/**
 * The model message for a dispatch: the mode's registry template with the
 * task context, once, and the sender's note. Description, project,
 * attachments and steps live only in `task_context` (TASK-1548). A review's
 * note is its feedback, which the template places itself.
 */
export function renderDispatchPrompt(
  template: string, mode: DispatchMode, task: PromptTask, origin: string, projectContext?: string, note?: string,
): string {
  const text = note?.trim() ?? "";
  const prompt = renderTaskPromptTemplate(template, {
    task_context: taskContext(mode, task, origin, projectContext),
    ...(mode === "review" ? {
      review_comment: text, previous_response: task.response ?? "",
      // The agents.review default before TASK-1548 still names these two; a
      // tenant row may carry it, and must not show a raw placeholder or a URL.
      task_url: task.shortId, finish_instruction: "",
    } : {}),
  });
  return mode !== "review" && text ? `${prompt}\n\n## Additional instructions\n\n${text}` : prompt;
}

/**
 * The one builder of what a dispatched bot reads. Null when the template
 * cannot be loaded; the caller fails the dispatch rather than sending a
 * prompt without instructions.
 */
export async function buildDispatchPrompt(input: {
  mode: DispatchMode;
  task: PromptTask;
  projectContext?: string;
  note?: string;
  origin: string;
  llmUrl: string;
  fetchImpl?: typeof fetch;
}): Promise<string | null> {
  const template = await fetchPromptTemplate(PROMPT_KEYS[input.mode], input.llmUrl, {
    fetchImpl: input.fetchImpl ?? fetch,
  });
  if (template === null) return null;
  return renderDispatchPrompt(template, input.mode, input.task, input.origin, input.projectContext, input.note);
}

/** The prompt a dispatch would send now, for a person to run by hand (Copy Prompt); null when it can't load. */
export async function previewDispatchPrompt(input: {
  task: DispatchTask; mode: DispatchMode; note?: string; fallbackOrigin: string;
}): Promise<string | null> {
  const llmUrl = await resolveLlmUrl();
  const origin = await resolveDispatchOrigin({ llmUrl, fallbackOrigin: input.fallbackOrigin });
  return buildDispatchPrompt({ ...input, projectContext: await projectContextOf(input.task), origin, llmUrl });
}

async function projectContextOf(task: DispatchTask): Promise<string | undefined> {
  if (!task.project) return undefined;
  const project = await prisma.agentProject.findUnique({
    where: { id: task.project.id }, select: { contextPrompt: true },
  });
  return project?.contextPrompt || undefined;
}
