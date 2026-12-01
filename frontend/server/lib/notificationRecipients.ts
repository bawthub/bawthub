/**
 * Default bell recipients for an entry with no user of its own (TASK-1183).
 *
 * The one rule for "who hears about this" when a writer has no user: the
 * configured `NOTIFICATION_ENTITY_ID` when it is a valid user id, otherwise
 * every real user profile (TASK-1337: never an implicit named person, never the
 * `_anonymous` bucket). An unreadable directory propagates, so callers fail
 * and retry instead of guessing.
 */
import { isWellFormedUserId, userDirectory, type UserDirectory } from "./identity/userDirectory";

export async function defaultNotificationRecipients(
  directory: Pick<UserDirectory, "list"> = userDirectory,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const configured = env.NOTIFICATION_ENTITY_ID?.trim();
  if (configured) {
    if (isWellFormedUserId(configured)) return [configured];
    console.warn("[notifications] NOTIFICATION_ENTITY_ID is not a valid user id; ignoring it");
  }
  return (await directory.list()).filter((id) => isWellFormedUserId(id));
}
