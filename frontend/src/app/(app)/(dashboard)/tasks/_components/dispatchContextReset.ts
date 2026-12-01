import { admitChatCommand } from "@/app/tasks/admitChatCommand";

/**
 * Reset the dispatching user's session with a bot before a task dispatch.
 * Sends "/new" for that user (never the backend default user) and waits only
 * for admission, so it is queued ahead of the dispatch. Throws when the reset
 * was not admitted so the caller can stop and show the failure instead of
 * running the task in the old context.
 */
export async function resetContextBeforeDispatch(
  { botId, userId }: { botId: string; userId: string },
  admit: typeof admitChatCommand = admitChatCommand,
): Promise<void> {
  const admitted = await admit({ botId, userId, content: "/new" });
  if (!admitted) {
    throw new Error("Couldn't clear the bot's context; task was not dispatched.");
  }
}
