export type WorkspaceDeliveryInput = {
  userId: string;
  targetBotId: string;
  message: string;
  additionalMessage?: string;
  resetContext?: boolean;
  taskId?: string | null;
  idempotencyKey: string;
  metadata: Record<string, unknown>;
};

export function appendWorkspaceMessage(message: string, additionalMessage?: string) {
  const note = additionalMessage?.trim();
  return note ? `${message.trim()}\n\nAdditional message from the user:\n${note}` : message.trim();
}

export function buildWorkspaceDelivery(input: WorkspaceDeliveryInput) {
  const userId = input.userId.trim().toLowerCase();
  const targetBotId = input.targetBotId.trim().toLowerCase();
  if (!userId) throw new Error("A user is required for a UI-initiated repository request");
  if (!targetBotId) throw new Error("A target bot is required for a repository request");

  // No sender_bot_id: a person sends this, and any name there is checked as a
  // bot the person must be allowed to see (TASK-5005).
  return {
    author_entity_type: "user" as const,
    author_entity_id: userId,
    target_bot_id: targetBotId,
    message: appendWorkspaceMessage(input.message, input.additionalMessage),
    task_id: input.taskId ?? undefined,
    message_kind: "PROGRESS",
    idempotency_key: input.idempotencyKey,
    metadata: input.metadata,
    prefer_steer: !input.resetContext,
    session_policy: input.resetContext ? "reset_retain_history" as const : "continue" as const,
    reset_reason: input.resetContext ? "User requested fresh context from the Repos workspace" : undefined,
  };
}
