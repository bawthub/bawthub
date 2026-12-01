/** Immutable evidence receipt; a deferral never changes resolution = OPEN. */
export interface TaskReviewDeferral {
  disposition: "DEFERRED_TO_TASK";
  findingId: string;
  task: string;
  taskId: string;
  taskShortId: string;
  scopeStep: string;
  scopeStepTitle: string;
  scopeStepOutput: string;
  scopeStepNote: string;
  actorType: "user" | "bot";
  actorId: string;
  deferredByReviewId: string;
  deferredAt: string;
}

export interface DeferralInput {
  findingId: string;
  task: string;
  scopeStep: string;
}

export function storedDeferral(value: unknown): TaskReviewDeferral | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const receipt = value as Record<string, unknown>;
  if (receipt.disposition !== "DEFERRED_TO_TASK" ||
      !["findingId", "task", "taskId", "taskShortId", "scopeStep", "scopeStepTitle",
        "scopeStepOutput", "scopeStepNote", "actorId", "deferredByReviewId", "deferredAt"]
        .every((key) => typeof receipt[key] === "string" && receipt[key] !== "") ||
      !["user", "bot"].includes(String(receipt.actorType))) return null;
  return value as TaskReviewDeferral;
}
