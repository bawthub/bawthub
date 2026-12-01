import { OPS_RELEASE_WINDOW_EVENT, STATE_CHANGED_WINDOW_EVENT } from "../../notifications/liveRefresh";
import { SYSTEM_EVENT_WINDOW_EVENT } from "../../notifications/systemEvents";
import { TASK_CHANGED_WINDOW_EVENT } from "../../tasks/taskChangedEvents";
import { HEALTH_CHANGED_WINDOW_EVENT } from "@/lib/systemHealthApi";
import { CAMPUS_WINDOW_EVENT } from "@/app/(app)/(dashboard)/tools/campus/campusModel";
import { AUTH_SETTINGS_CHANGED_EVENT } from "@/lib/auth/oidcSettings";
import { UI_NAVIGATE_WINDOW_EVENT } from "../autopilot";

/** Unified-stream frames another module owns, relayed as window events. */
const WINDOW_RELAYS: ReadonlyMap<string, string> = new Map([
  ["bot_profile_changed", "app:bot-profile-changed"],
  ["prompt_schedule_changed", "app:prompt-schedule-changed"],
  // TASK-1396/1402: one handler for both, useTaskChangedEvents (src/app/tasks).
  ["task_changed", TASK_CHANGED_WINDOW_EVENT],
  ["project_changed", TASK_CHANGED_WINDOW_EVENT],
  ["auth_settings_changed", AUTH_SETTINGS_CHANGED_EVENT],
  // TASK-1745: useSystemEventHistory ingests durable ledger receipts.
  ["system_event", SYSTEM_EVENT_WINDOW_EVENT],
  // TASK-2107: release state moves; release views refresh from it (liveRefresh).
  ["ops_release_transition", OPS_RELEASE_WINDOW_EVENT],
  // TASK-2105 S4: the health verdict moved; useSystemHealth refetches it.
  ["health_changed", HEALTH_CHANGED_WINDOW_EVENT],
  // TASK-2109: shared state moved (ops, GPU, holds, policies, media, schedules).
  ["state_changed", STATE_CHANGED_WINDOW_EVENT],
  // TASK-2119: bot location and house state, for the Campus view.
  ["bot_location_changed", CAMPUS_WINDOW_EVENT],
  ["house_state_changed", CAMPUS_WINDOW_EVENT],
  // TASK-2131: what a house's preview serves.
  ["house_preview_changed", CAMPUS_WINDOW_EVENT],
  // TASK-2470: running and latest agent harness versions.
  ["harness_versions_changed", CAMPUS_WINDOW_EVENT],
  ["harness_latest_changed", CAMPUS_WINDOW_EVENT],
  // TASK-2626: a bot asked to move the app page beside its chat (AutopilotNavigator).
  ["ui_navigate", UI_NAVIGATE_WINDOW_EVENT],
]);

/** Dispatch a relayed frame with itself as `detail`; false when it isn't one. */
export function relayWindowFrame(data: { _type?: unknown } | null | undefined): boolean {
  const name = typeof data?._type === "string" ? WINDOW_RELAYS.get(data._type) : undefined;
  if (!name) return false;
  window.dispatchEvent(new CustomEvent(name, { detail: data }));
  return true;
}
