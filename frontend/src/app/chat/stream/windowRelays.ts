import { emitAppEvent, type RelayedEventName } from "@/lib/appEvents";

/** Unified-stream frames another module owns, relayed as window events. */
const WINDOW_RELAYS: ReadonlyMap<string, RelayedEventName> = new Map([
  ["bot_profile_changed", "app:bot-profile-changed"],
  ["prompt_schedule_changed", "app:prompt-schedule-changed"],
  // TASK-1396/1402: one handler for both, useTaskChangedEvents (src/app/tasks).
  ["task_changed", "app:task-changed"],
  ["project_changed", "app:task-changed"],
  ["auth_settings_changed", "app:auth-settings-changed"],
  // TASK-1745: useSystemEventHistory ingests durable ledger receipts.
  ["system_event", "app:system-event"],
  // TASK-2105 S4: the health verdict moved; useSystemHealth refetches it.
  ["health_changed", "app:health-changed"],
  // TASK-3210: the Services inventory moved; the frame carries its rows.
  ["services_changed", "app:services-changed"],
  // TASK-2109: shared state moved (ops, GPU, holds, policies, media, schedules).
  ["state_changed", "app:state-changed"],
  // TASK-2119: bot location and house state, for the Campus view.
  ["bot_location_changed", "app:campus-changed"],
  ["house_state_changed", "app:campus-changed"],
  // TASK-2131: what a house's preview serves.
  ["house_preview_changed", "app:campus-changed"],
  // TASK-2470: running and latest agent harness versions.
  ["harness_versions_changed", "app:campus-changed"],
  ["harness_latest_changed", "app:campus-changed"],
  // TASK-2626: a bot asked to move the app page beside its chat (AutopilotNavigator).
  ["ui_navigate", "app:ui-navigate"],
  // TASK-4515: a bot on a call reads or changes a setting (CallSettingRequests).
  ["call_setting", "app:call-setting"],
  // TASK-4660: a bot acts in the app when asked: open, close, pin, hang up (CallSettingRequests).
  ["call_action", "app:call-action"],
  // TASK-3183: events that carry the changed rows; caches patch from them.
  ["notification_changed", "app:notification-changed"],
  ["ops_jobs_live", "app:ops-jobs-live"],
  ["bot_colors_changed", "app:bot-colors-changed"],
  // TASK-3179: a usage report the server read (useProviderBalanceEvents).
  ["provider_usage", "app:provider-usage"],
  // TASK-3207: a conversation's changed-file list, with the rows.
  ["changed_files_changed", "app:changed-files-changed"],
  // TASK-3335: one user's homepage Look at list, with its items.
  ["look_at_changed", "app:look-at-changed"],
  // TASK-4086: one user's reminders and reports, with the whole list.
  ["coming_up_changed", "app:coming-up-changed"],
  // TASK-4360: one user's topic report finished or was opened, with its row (Ops > Reports).
  ["topic_report_saved", "app:topic-report-saved"],
  // TASK-4090: what a bot remembers about one user changed, with the rows and the update's state.
  ["companion_memory", "app:companion-memory-changed"],
  // TASK-4985: a bot plays a move on its avatar, or asks which it has (useBotMoves).
  ["avatar_animation", "app:avatar-animation"],
  // TASK-3460: a bot put a saved preset on the user's avatar (AvatarViewer).
  ["avatar_preset_changed", "app:avatar-preset-changed"],
  // TASK-3889: the user picked another avatar, maybe on another device (preferences store).
  ["avatar_model_changed", "app:avatar-model-changed"],
  // TASK-3589: a vote changed an animation clip's tuning (motion selector).
  ["avatar_clip_tuning_changed", "app:avatar-clip-tuning-changed"],
  // TASK-3611: an uploaded image's background caption is ready (mediaCaptions).
  ["media_caption_changed", "app:media-caption-changed"],
  // TASK-3646: one feedback row changed or was deleted (FeedbackList).
  ["feedback_changed", "app:feedback-changed"],
  // TASK-3733: Ollama downloads moved, with the whole list (ollamaPullsLive).
  ["ollama_pulls_changed", "app:ollama-pulls-changed"],
  // TASK-3790: a bot asked to see or use this computer (desktop avatar app).
  ["computer_use", "app:computer-use"],
  // TASK-4073: bots were allowed on this computer, or no longer are, with the state.
  ["computer_access_changed", "app:computer-access-changed"],
  // TASK-4176: a file joined or left the media library, with its row (Media page).
  ["media_library_changed", "app:media-library-changed"],
  // TASK-4127: the picture and video models or their defaults changed, with the whole library.
  ["media_models_changed", "app:media-models-changed"],
  // TASK-4926: a Playground page saved something, with the keys that changed (savedPage).
  ["playground_saved", "app:playground-saved"],
  // TASK-4701: the web search settings were saved or a source was tested, with the settings.
  ["search_settings_changed", "app:search-settings-changed"],
  // TASK-4919: one person's bug report was drafted, sent or refused, with where it is now (BugReportHost).
  ["bug_report_changed", "app:bug-report-changed"],
  // TASK-4777: remote access moved on a step, with what is set up (Settings › Phone app).
  ["away_network_changed", "app:away-network-changed"],
  // TASK-4766: the outside companies whose AI the server uses, with the whole list.
  ["outside_ai_changed", "app:outside-ai-changed"],
  // TASK-4948: a helper PC came, went, changed or moved on a run, with every row (Settings › Helper PCs).
  ["helper_pcs", "app:helper-pcs"],
]);

/** Dispatch a relayed frame with itself as `detail`; false when it isn't one. */
export function relayWindowFrame(data: { _type?: unknown } | null | undefined): boolean {
  const name = typeof data?._type === "string" ? WINDOW_RELAYS.get(data._type) : undefined;
  if (!name) return false;
  emitAppEvent(name, data);
  return true;
}
