/** Fail loudly rather than silently truncating a browser task history. */
export const MAX_TASK_CONTEXT_TURNS = 500;

export class TaskConversationContextError extends Error {
  constructor(
    readonly code: "TOO_MANY_TURNS",
    message: string,
  ) {
    super(message);
    this.name = "TaskConversationContextError";
  }
}
