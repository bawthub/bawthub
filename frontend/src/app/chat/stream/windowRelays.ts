import { OPS_RELEASE_WINDOW_EVENT, STATE_CHANGED_WINDOW_EVENT } from "../../notifications/liveRefresh";
import { SYSTEM_EVENT_WINDOW_EVENT } from "../../notifications/systemEvents";
import { TASK_CHANGED_WINDOW_EVENT } from "../../tasks/taskChangedEvents";
import { HEALTH_CHANGED_WINDOW_EVENT, SERVICES_CHANGED_WINDOW_EVENT } from "@/lib/systemHealthApi";
import { CAMPUS_WINDOW_EVENT } from "@/app/(app)/(dashboard)/tools/campus/campusModel";
import { AUTH_SETTINGS_CHANGED_EVENT } from "@/lib/auth/oidcSettings";
import { UI_NAVIGATE_WINDOW_EVENT } from "../autopilot";
import { NOTIFICATION_CHANGED_WINDOW_EVENT } from "../../notifications/feedRefreshTriggers";
import { OPS_JOBS_LIVE_WINDOW_EVENT } from "../../system/opsJobsLive";
import { BOT_COLORS_CHANGED_WINDOW_EVENT } from "@/lib/botColorsLive";
import { PROVIDER_USAGE_EVENT } from "../usage/balanceEvents";
import { CHANGED_FILES_CHANGED_WINDOW_EVENT } from "../changedFiles/changedFilesLive";
import { LOOK_AT_CHANGED_WINDOW_EVENT } from "@/lib/lookAtLive";
import { AVATAR_MODEL_CHANGED_WINDOW_EVENT } from "@/lib/avatarModelLive";
import { AVATAR_PRESET_CHANGED_WINDOW_EVENT } from "@/lib/avatarPresetLive";
import { MEDIA_CAPTION_CHANGED_WINDOW_EVENT } from "@/lib/mediaCaptions";
import { AVATAR_CLIP_TUNING_CHANGED_WINDOW_EVENT } from "@/lib/avatarClipReview";
import { OLLAMA_PULLS_CHANGED_WINDOW_EVENT } from "@/lib/ui/ollamaPullsLive";
import { FEEDBACK_CHANGED_WINDOW_EVENT } from "@/lib/feedback";
import { COMPUTER_USE_WINDOW_EVENT } from "../../avatar/computerUse";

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
  // TASK-3210: the Services inventory moved; the frame carries its rows.
  ["services_changed", SERVICES_CHANGED_WINDOW_EVENT],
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
  // TASK-3183: events that carry the changed rows; caches patch from them.
  ["notification_changed", NOTIFICATION_CHANGED_WINDOW_EVENT],
  ["ops_jobs_live", OPS_JOBS_LIVE_WINDOW_EVENT],
  ["bot_colors_changed", BOT_COLORS_CHANGED_WINDOW_EVENT],
  // TASK-3179: a usage report the server read (useProviderBalanceEvents).
  ["provider_usage", PROVIDER_USAGE_EVENT],
  // TASK-3207: a conversation's changed-file list, with the rows.
  ["changed_files_changed", CHANGED_FILES_CHANGED_WINDOW_EVENT],
  // TASK-3335: one user's homepage Look at list, with its items.
  ["look_at_changed", LOOK_AT_CHANGED_WINDOW_EVENT],
  // TASK-3460: a bot put a saved preset on the user's avatar (AvatarViewer).
  ["avatar_preset_changed", AVATAR_PRESET_CHANGED_WINDOW_EVENT],
  // TASK-3889: the user picked another avatar, maybe on another device (preferences store).
  ["avatar_model_changed", AVATAR_MODEL_CHANGED_WINDOW_EVENT],
  // TASK-3589: a vote changed an animation clip's tuning (motion selector).
  ["avatar_clip_tuning_changed", AVATAR_CLIP_TUNING_CHANGED_WINDOW_EVENT],
  // TASK-3611: an uploaded image's background caption is ready (mediaCaptions).
  ["media_caption_changed", MEDIA_CAPTION_CHANGED_WINDOW_EVENT],
  // TASK-3646: one feedback row changed or was deleted (FeedbackList).
  ["feedback_changed", FEEDBACK_CHANGED_WINDOW_EVENT],
  // TASK-3733: Ollama downloads moved, with the whole list (ollamaPullsLive).
  ["ollama_pulls_changed", OLLAMA_PULLS_CHANGED_WINDOW_EVENT],
  // TASK-3790: a bot asked to see or use this computer (desktop avatar app).
  ["computer_use", COMPUTER_USE_WINDOW_EVENT],
]);

/** Dispatch a relayed frame with itself as `detail`; false when it isn't one. */
export function relayWindowFrame(data: { _type?: unknown } | null | undefined): boolean {
  const name = typeof data?._type === "string" ? WINDOW_RELAYS.get(data._type) : undefined;
  if (!name) return false;
  window.dispatchEvent(new CustomEvent(name, { detail: data }));
  return true;
}
