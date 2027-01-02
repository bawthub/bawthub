/**
 * TASK-1396: tell open UIs which tasks a committed write changed.
 *
 * One POST per committed TaskUpdateHandler.run to llm-bawt's
 * /v1/events/task-changed, which publishes {_type:"task_changed", task_ids}
 * on the unified event stream every window already reads. TASK-3987: it also
 * carries the changed tasks' board rows, so open boards update those rows in
 * place instead of reloading every task.
 *
 * Best effort by design: the write has already committed, so a slow, missing
 * or failing endpoint is logged and dropped, never retried and never surfaced
 * to the writer. A client that missed an event refetches on its next SSE
 * hello (reconnect).
 */

import { llmFetch } from "../llmFetch";
import { WORKSPACE_SERVER } from "../workspaceServer";
import type { TaskChange } from "./taskChange";

/** The endpoints' cap per call; a larger set is sent as null ("refetch all task views"). */
export const TASK_CHANGED_MAX_IDS = 100;

/** Long enough for a LAN round trip, short enough that a hung endpoint holds nothing. */
const PUBLISH_TIMEOUT_MS = 2000;

/** The request body for a set of changed task ids; null when nothing changed. */
export function taskChangedBody(
  ids: ReadonlySet<string>,
  change?: TaskChange | null,
): { _type: "task_changed"; task_ids: string[] | null; blocked_count?: number; blocked_count_at?: number; rows?: TaskChange["rows"] } | null {
  if (ids.size === 0) return null;
  const body = { _type: "task_changed" as const, task_ids: ids.size > TASK_CHANGED_MAX_IDS ? null : [...ids] };
  if (!change) return body;
  return { ...body, blocked_count: change.count, blocked_count_at: change.at, ...(change.rows && { rows: change.rows }) };
}

/** The request body for a set of changed project ids (TASK-1402); null when nothing changed. */
export function projectChangedBody(ids: ReadonlySet<string>): { _type: "project_changed"; project_ids: string[] | null } | null {
  if (ids.size === 0) return null;
  return { _type: "project_changed", project_ids: ids.size > TASK_CHANGED_MAX_IDS ? null : [...ids] };
}

/**
 * Publish `ids`; resolves once it has been sent or given up on, and never
 * rejects. `change` is what readTaskChange read after the commit: the BLOCKED
 * total (TASK-3180) and the changed rows, under one stamp, so the Tasks badge
 * and open boards update in place.
 */
export async function publishTaskChanged(ids: ReadonlySet<string>, change?: TaskChange | null): Promise<void> {
  await publishEvent("task-changed", taskChangedBody(ids, change));
}

/**
 * TASK-1402: publish a committed project create, rename or delete on the same
 * stream. Open UIs treat it as a full task refresh (task rows embed the
 * project's name and color). Same contract as publishTaskChanged: never rejects.
 */
export async function publishProjectChanged(ids: ReadonlySet<string>): Promise<void> {
  await publishEvent("project-changed", projectChangedBody(ids));
}

/**
 * TASK-2105 S4: the system health verdict changed. TASK-3210: the event
 * carries the whole verdict (what /api/system/health returns), so open UIs
 * write it into their cache instead of refetching. llm-bawt sends a non-admin's
 * window `nonAdmin` in its place. Never rejects. TASK-3922: a
 * preview server in a workspace sends neither this nor the inventory below.
 */
export async function publishHealthChanged<T extends { status: "ok" | "degraded" | "down" }>(health: T, nonAdmin: T, workspace = WORKSPACE_SERVER): Promise<void> {
  if (workspace) return;
  await publishEvent("health-changed", { _type: "health_changed", status: health.status, health, non_admin_health: nonAdmin });
}

/**
 * TASK-3210: the first-party service inventory moved. `services` is exactly
 * what /api/system/ops/services returns; the Services view replaces its rows
 * from it instead of refetching. Never rejects.
 */
export async function publishServicesChanged(services: object, workspace = WORKSPACE_SERVER): Promise<void> {
  if (workspace) return;
  await publishEvent("services-changed", { _type: "services_changed", services });
}

/** TASK-4766: the outside AI companies changed, with the whole list. Never rejects. */
export async function publishOutsideAiChanged(companies: object[], workspace = WORKSPACE_SERVER): Promise<void> {
  if (workspace) return;
  await publishEvent("outside-ai-changed", { _type: "outside_ai_changed", companies });
}

/** Closed, content-free invalidation: no provider metadata or credentials. */
export async function publishAuthSettingsChanged(): Promise<void> {
  await publishEvent("auth-settings-changed", { _type: "auth_settings_changed" });
}

/**
 * TASK-3183: a committed bell change for one user, with the rows. llm-bawt
 * sends it only to that user's windows. Same contract: never rejects.
 */
export async function publishNotificationChanged(body: { _type: "notification_changed"; user_id: string; [key: string]: unknown }): Promise<void> {
  await publishEvent("notification-changed", body);
}

/** TASK-3183: a committed bot-color edit, with the whole palette. Never rejects. */
export async function publishBotColorsChanged(body: { _type: "bot_colors_changed"; [key: string]: unknown }): Promise<void> {
  await publishEvent("bot-colors-changed", body);
}

/**
 * TASK-3335: one user's homepage "Look at" list changed, with its active
 * items. llm-bawt sends it only to that user's windows. Never rejects.
 */
export async function publishLookAtChanged(body: { _type: "look_at_changed"; user_id: string; at: number; items: object[] }): Promise<void> {
  await publishEvent("look-at-changed", body);
}

/**
 * TASK-3460: a bot put a saved preset on one user's avatar; that user's open
 * viewers of the model apply it like a Presets-panel pick. Never rejects.
 */
export async function publishAvatarPresetChanged(body: { _type: "avatar_preset_changed"; user_id: string; at: number; modelPath: string; preset: object; by: string }): Promise<void> {
  await publishEvent("avatar-preset-changed", body);
}

/**
 * TASK-3889: a user picked another avatar; their open windows on every device
 * follow it. With `only`, it's one bot's: its pin (null: unpinned), or what it
 * wears just for now (TASK-4741). Never rejects.
 */
export async function publishAvatarModelChanged(
  userId: string, modelPath: string | null, only?: { scope: "pin" | "now"; bot: string },
): Promise<void> {
  await publishEvent("avatar-model-changed", { _type: "avatar_model_changed", user_id: userId, at: Date.now(), modelPath, ...only });
}

/**
 * TASK-3589: a vote changed one animation clip's stored tuning; that user's
 * open viewers of the model apply the row. Never rejects.
 */
export async function publishAvatarClipTuningChanged(body: {
  _type: "avatar_clip_tuning_changed"; user_id: string; at: number;
  modelPath: string; clipId: string; vetoedSlots: string[]; speed: number;
}): Promise<void> {
  await publishEvent("avatar-clip-tuning-changed", body);
}

/**
 * TASK-3646: one feedback item was created/changed (the row) or deleted (its
 * id); the owner's open feedback lists patch it in. Never rejects.
 */
export async function publishFeedbackChanged(userId: string, change: { item: object } | { deletedId: string }): Promise<void> {
  await publishEvent("feedback-changed", { _type: "feedback_changed", user_id: userId, at: Date.now(), ...change });
}

type EventRoute = "task-changed" | "project-changed" | "health-changed" | "auth-settings-changed"
  | "notification-changed" | "bot-colors-changed" | "services-changed" | "look-at-changed"
  | "avatar-preset-changed" | "avatar-model-changed" | "avatar-clip-tuning-changed" | "feedback-changed"
  | "outside-ai-changed";

/** POST one event body to llm-bawt's /v1/events/<route>; log and drop any failure. */
async function publishEvent(route: EventRoute, body: { _type: string; [key: string]: unknown } | null): Promise<void> {
  if (!body) return;
  try {
    const response = await llmFetch(null, `/v1/events/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      timeoutMs: PUBLISH_TIMEOUT_MS,
    });
    if (!response.ok) console.warn(`[task-events] ${body._type} publish returned ${response.status}; dropped`);
  } catch (err) {
    console.warn(`[task-events] ${body._type} publish failed; dropped`, err);
  }
}
