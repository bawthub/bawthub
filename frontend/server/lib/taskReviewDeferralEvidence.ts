import { Prisma } from "@prisma/client";
import { resolveLlmUrl } from "./llmUrl";
import { taskWhere } from "./taskLookup";
import { ReviewRuleError } from "./taskReviewRecheck";
import type { DeferralInput, TaskReviewDeferral } from "@/lib/taskReviewDeferral";

/** Before taking review locks. A failed directory read never grants authority. */
export async function loadScopeCoordinators(): Promise<Set<string> | null> {
  try {
    const origin = await resolveLlmUrl();
    const response = await fetch(`${origin}/v1/bot-tags`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    const body = await response.json() as { data?: Array<{ capabilities?: string[]; used_by?: Array<{ bot: string; has_profile: boolean }> }> };
    if (!Array.isArray(body.data)) return null;
    return new Set(body.data.filter((tag) => Array.isArray(tag.capabilities) && tag.capabilities.includes("coordinate"))
      .flatMap((tag) => (Array.isArray(tag.used_by) ? tag.used_by : [])
        .filter((use) => use.has_profile === true && typeof use.bot === "string").map((use) => use.bot)));
  } catch {
    return null;
  }
}

/** Validate and snapshot a ruling under the r1 lock, then the step row lock. */
export async function prepareDeferral(
  tx: Prisma.TransactionClient, taskId: string, input: DeferralInput, coordinators: Set<string> | null,
): Promise<Omit<TaskReviewDeferral, "deferredByReviewId" | "deferredAt">> {
  const target = await tx.agentTask.findUnique({ where: taskWhere(input.task), select: { id: true, shortId: true } });
  if (!target || target.id === taskId) {
    throw new ReviewRuleError(400, "invalid_deferral_task", "A Blocker deferral needs an existing, different follow-up task");
  }
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "AgentStep" WHERE "id" = ${input.scopeStep} AND "taskId" = ${taskId} FOR UPDATE`;
  if (!locked.length) throw new ReviewRuleError(400, "scope_step_not_found", "Scope ruling must be a step on the reviewed task");
  const step = await tx.agentStep.findUniqueOrThrow({ where: { id: input.scopeStep } });
  if (step.status !== "COMPLETED" || !step.output || step.output.length > 8000 || step.title.length > 2000) {
    throw new ReviewRuleError(400, "invalid_scope_step", "Scope ruling needs a completed step and at most 8000 characters of structured output");
  }
  let ruling: Record<string, unknown>;
  try {
    ruling = JSON.parse(step.output);
    if (!ruling || typeof ruling !== "object" || Array.isArray(ruling)) throw new Error("not an object");
  } catch {
    throw new ReviewRuleError(400, "invalid_scope_ruling", "Scope output must be JSON with disposition, findingId, task and note");
  }
  const ruledTarget = typeof ruling.task === "string"
    ? await tx.agentTask.findUnique({ where: taskWhere(ruling.task), select: { id: true } }) : null;
  if (ruling.disposition !== "DEFERRED_TO_TASK" || ruling.findingId !== input.findingId ||
      ruledTarget?.id !== target.id || typeof ruling.note !== "string" || !ruling.note.trim() || ruling.note.length > 2000) {
    throw new ReviewRuleError(400, "scope_ruling_mismatch", "Scope ruling must name this finding and follow-up task, with a reason");
  }
  const events = await tx.agentActivity.findMany({
    where: {
      taskId, createdAt: { gte: step.createdAt },
      type: { in: ["step.created", "step.updated", "step.status_changed"] },
      OR: [
        { meta: { path: ["stepId"], equals: step.id } },
        { meta: { path: ["stepIds"], array_contains: [step.id] } },
        { meta: { path: ["batch"], equals: true } },
      ],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  // Legacy bulk edits can change title/output but do not identify their rows.
  // Refuse ambiguous evidence rather than attributing rewritten text to its creator.
  const unattributed = events.some((event) => {
    const meta = event.meta as Record<string, unknown> | null;
    return meta?.batch === true && !Array.isArray(meta.stepIds);
  });
  const last = events.find((event) => {
    const meta = event.meta as Record<string, unknown> | null;
    const namesStep = meta?.stepId === step.id || (Array.isArray(meta?.stepIds) && meta.stepIds.includes(step.id));
    // Completion is not authorship. Bulk edits emit per-row field evidence;
    // their summary, like a status-only flip, cannot adopt somebody else's text.
    const writesContent = event.type === "step.created" ||
      ((event.type === "step.updated" || event.type === "step.status_changed") && Array.isArray(meta?.fields) &&
        meta.fields.some((field) => field === "title" || field === "output"));
    return namesStep && writesContent;
  });
  if (unattributed || !last?.actorId) {
    throw new ReviewRuleError(409, "scope_step_unattributed", "Scope step has no unambiguous attributable final writer");
  }
  if (last.actorType !== "user" && (last.actorType !== "bot" || !coordinators?.has(last.actorId))) {
    throw new ReviewRuleError(403, "scope_coordinator_required", "Scope ruling must be recorded by a user or a bot with coordinate capability");
  }
  return {
    disposition: "DEFERRED_TO_TASK", findingId: input.findingId,
    task: input.task, taskId: target.id, taskShortId: target.shortId,
    scopeStep: step.id, scopeStepTitle: step.title, scopeStepOutput: step.output, scopeStepNote: ruling.note,
    actorType: last.actorType as "user" | "bot", actorId: last.actorId,
  };
}

/** Persist only once and never settle the finding. SQL NULL, not JSON null. */
export async function writeDeferral(
  tx: Prisma.TransactionClient, receipt: TaskReviewDeferral,
): Promise<void> {
  const result = await tx.agentTaskReviewFinding.updateMany({
    where: { id: receipt.findingId, resolution: "OPEN", deferral: { equals: Prisma.DbNull } },
    data: { deferral: { ...receipt } },
  });
  if (result.count !== 1) throw new ReviewRuleError(409, "finding_already_deferred", "Finding is already deferred or resolved");
}
