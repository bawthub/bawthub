/**
 * Which tools have a readable result renderer, and the one-line summary each
 * puts in the collapsed card header (TASK-1519, TASK-1556).
 *
 * Kept free of React so `toolMeta` can use it without pulling renderer
 * components into its import graph. `registry.tsx` maps every id here to its
 * Body; the typed map makes a missing Body a compile error.
 */

import type { ToolActivityCall } from "../activity/agentActivity";
import { toolResultNeedsInspector } from "../activity/toolResultApi";
import { isRecallToolName, recallHeaderSummary } from "../recallResult";
import { messageByIdSummary, messageListSummary, messagesContextSummary, messagesFindSummary } from "./messageResults";
import { deliverySummary, opsJobSummary } from "./opsResults";
import { botsAvailableSummary } from "./botsResults";
import { mcpTool } from "./parse";
import { normalizeToolName } from "../toolPresentation";
import { approvalsSummary, deliveryGetSummary, deliveryListSummary, houseSummary, operationsSummary, quiesceAckSummary, wakeupSummary } from "./controlResults";
import {
  contextHealthSummary, contextResetSummary, selfModelSummary, selfRecapSummary, selfTailSummary, sessionsSummary, systemPromptSummary,
} from "./agentResults";
import { activitySummary, initiativeSummary, toolCallsSummary } from "./traceResults";
import { monitorsSummary, notificationsSummary, notifySummary } from "./alertResults";
import { compactSummary, forwardSummary, routeSummary } from "./relayResults";
import { toolSearchSummary } from "./toolSearchResults";
import { cutTaskReadSummary, taskBoardSummary, taskListSummary, taskReadSummary } from "./taskResults";
import { readPictures } from "./readPictures";
import { isWorkingMemoryWriteName, workingMemorySummary, workingMemoryWriteSummary } from "./workingMemoryResults";
import { stepWriteSummary, taskWriteSummary } from "./taskWriteResults";
import { taskReviewSummary } from "./taskReviewResults";
import { projectSummary } from "./projectResults";
import { BROWSER_TOOLS, browserSummary } from "./browserResults";
import {
  attachmentPictures, attachmentSummary, crawlSummary, generatedImageSummary, speechSummary, webSearchSummary,
} from "./webMediaResults";
import {
  announcementSummary, mediaAddSummary, mediaHistorySummary, mediaLookupSummary, mediaPipelineSummary, mediaQueueSummary,
  lookAtSummary, mediaStatsSummary, profileSummary, speakersSummary,
} from "./mediaHomeResults";
import { isSecretShowName, secretShow } from "../secretShow";

export interface ToolResultSummaryEntry {
  /** Stable id; also the key of the Body in `registry.tsx`. */
  id: string;
  matches(name: string): boolean;
  /** One line for the collapsed header; null keeps the default detail. */
  summarize?(call: ToolActivityCall): string | null;
  /** The same line when only the start of the result is here. */
  summarizeCut?(call: ToolActivityCall): string | null;
  /** A finished card's header leads with the outcome, not the arguments. */
  resultHeader?: boolean;
  /** The body is the point of the call: the card opens at every density. */
  opensItself?: boolean;
  /** The body shows in full whether or not the card is open, so it never opens
   * for its draft or running preview. */
  bodyAlwaysShown?: boolean;
  /** For a tool that returns pictures: whether this card holds nothing else, so
   * it needs less room than a text card. */
  pictures?(call: ToolActivityCall): HoldsPictures;
}

/** `unsure`: the call is still being written and doesn't say yet. */
export type HoldsPictures = boolean | "unsure";

export const TOOL_RESULT_ENTRIES = [
  { id: "context_recall", matches: isRecallToolName, summarize: recallHeaderSummary },
  { id: "tasks_board", matches: mcpTool("tasks_board"), summarize: taskBoardSummary },
  { id: "working_memory_list", matches: mcpTool("working_memory_list"), summarize: workingMemorySummary },
  { id: "working_memory_write", matches: isWorkingMemoryWriteName, summarize: workingMemoryWriteSummary, resultHeader: true },
  { id: "tasks_list", matches: mcpTool("tasks_list", "tasks_search_semantic"), summarize: taskListSummary },
  { id: "tasks_get", matches: mcpTool("tasks_get"), summarize: taskReadSummary, summarizeCut: cutTaskReadSummary },
  { id: "tasks_get_context", matches: mcpTool("tasks_get_context"), summarize: taskReadSummary, summarizeCut: cutTaskReadSummary },
  { id: "messages_find", matches: mcpTool("messages_find"), summarize: messagesFindSummary },
  { id: "messages_context", matches: mcpTool("messages_context"), summarize: messagesContextSummary },
  { id: "messages_get_by_id", matches: mcpTool("messages_get_by_id"), summarize: messageByIdSummary },
  { id: "message_list", matches: mcpTool("messages_get", "messages_preview_recent", "messages_search_all", "messages_add"), summarize: messageListSummary },
  { id: "bots_send_message", matches: mcpTool("bots_send_message"), summarize: deliverySummary, bodyAlwaysShown: true },
  { id: "ops_job", matches: mcpTool("ops_run", "ops_job_status", "ops_job_cancel"), summarize: opsJobSummary },
  { id: "bots_list_available", matches: mcpTool("bots_list_available"), summarize: botsAvailableSummary },
  { id: "tool_search", matches: (name: string) => normalizeToolName(name) === "ToolSearch", summarize: toolSearchSummary },
  { id: "tasks_write", matches: mcpTool("tasks_create", "tasks_update", "tasks_associate_current", "tasks_add_dependency", "tasks_remove_dependency", "tasks_promote", "tasks_regenerate", "tasks_delete"), summarize: taskWriteSummary, resultHeader: true },
  { id: "tasks_reviews", matches: mcpTool("tasks_reviews_add", "tasks_reviews_list", "tasks_reviews_resolve_finding"), summarize: taskReviewSummary, resultHeader: true },
  { id: "steps_write", matches: mcpTool("steps_add", "steps_update", "steps_set", "steps_reorder", "steps_delete"), summarize: stepWriteSummary, resultHeader: true },
  { id: "projects", matches: mcpTool("projects_list", "projects_get", "projects_get_context", "projects_create", "projects_update", "projects_delete"), summarize: projectSummary, resultHeader: true },
  // TASK-2622: browser, web and media tools.
  { id: "browser", matches: mcpTool(...BROWSER_TOOLS), summarize: browserSummary },
  // `search` and `web_fetch` are llm-bawt's own chat-harness tools (TASK-3714).
  { id: "web_search", matches: (name: string) => name === "search" || mcpTool("web_search", "x_search")(name) || normalizeToolName(name) === "WebSearch", summarize: webSearchSummary },
  { id: "crawl_page", matches: mcpTool("md", "crawl", "web_fetch"), summarize: crawlSummary },
  { id: "attachment_get", matches: mcpTool("attachment_get"), summarize: attachmentSummary, pictures: attachmentPictures },
  { id: "speech_generate", matches: mcpTool("speech_generate"), summarize: speechSummary },
  { id: "generate_image", matches: mcpTool("generate_image"), summarize: generatedImageSummary },
  { id: "media_lookup", matches: mcpTool("media_lookup"), summarize: mediaLookupSummary },
  { id: "media_pipeline_status", matches: mcpTool("media_pipeline_status"), summarize: mediaPipelineSummary },
  { id: "media_queue", matches: mcpTool("media_queue"), summarize: mediaQueueSummary },
  { id: "media_history", matches: mcpTool("media_history"), summarize: mediaHistorySummary },
  { id: "media_library_stats", matches: mcpTool("media_library_stats"), summarize: mediaStatsSummary },
  { id: "media_add", matches: mcpTool("media_add"), summarize: mediaAddSummary },
  { id: "home_audio_devices", matches: mcpTool("home_audio_devices"), summarize: speakersSummary },
  { id: "home_audio_job", matches: mcpTool("home_audio_enqueue", "home_audio_status", "home_audio_cancel"), summarize: announcementSummary },
  { id: "home_look_at", matches: mcpTool("home_look_at"), summarize: lookAtSummary },
  { id: "profile", matches: mcpTool("profile"), summarize: profileSummary },
  { id: "bots_deliveries_list", matches: mcpTool("bots_deliveries_list"), summarize: deliveryListSummary },
  { id: "bots_delivery_get", matches: mcpTool("bots_delivery_get", "bots_delivery_cancel"), summarize: deliveryGetSummary },
  { id: "schedule_wakeup", matches: mcpTool("schedule_wakeup"), summarize: wakeupSummary },
  { id: "ops_list_operations", matches: mcpTool("ops_list_operations"), summarize: operationsSummary },
  { id: "ops_approvals", matches: mcpTool("ops_approvals_list", "ops_approvals_get", "ops_approval_resolve", "ops_approval_withdraw"), summarize: approvalsSummary },
  { id: "self_house", matches: mcpTool("self_house"), summarize: houseSummary },
  { id: "ops_quiesce_ack", matches: mcpTool("ops_quiesce_ack"), summarize: quiesceAckSummary },
  { id: "agent_context_health", matches: mcpTool("agent_context_health"), summarize: contextHealthSummary },
  { id: "agent_context_reset", matches: mcpTool("agent_context_reset"), summarize: contextResetSummary },
  { id: "sessions", matches: mcpTool("sessions_get", "sessions_get_active", "sessions_list", "sessions_rotate", "sessions_close", "sessions_get_or_create_active"), summarize: sessionsSummary },
  { id: "self_model", matches: mcpTool("self_model"), summarize: selfModelSummary },
  { id: "self_system_prompt", matches: mcpTool("self_system_prompt"), summarize: systemPromptSummary },
  { id: "self_tail", matches: mcpTool("self_tail"), summarize: selfTailSummary },
  { id: "self_recap", matches: mcpTool("self_recap"), summarize: selfRecapSummary },
  { id: "tool_calls", matches: mcpTool("tool_calls"), summarize: toolCallsSummary },
  { id: "activity_get", matches: mcpTool("activity_get"), summarize: activitySummary },
  { id: "initiative_state", matches: mcpTool("initiative_state"), summarize: initiativeSummary },
  { id: "monitors", matches: mcpTool("monitors_list", "monitors_test", "monitors_upsert", "monitors_mute"), summarize: monitorsSummary },
  { id: "notifications_list", matches: mcpTool("notifications_list"), summarize: notificationsSummary },
  { id: "notify_user", matches: mcpTool("notify_user"), summarize: notifySummary },
  { id: "bots_route_message", matches: mcpTool("bots_route_message"), summarize: routeSummary },
  { id: "self_fwd", matches: mcpTool("self_fwd"), summarize: forwardSummary },
  { id: "agent_context_compact", matches: mcpTool("agent_context_compact"), summarize: compactSummary },
  { id: "secret_show", matches: isSecretShowName, summarize: (call) => secretShow(call)?.label ?? null, opensItself: true },
] as const satisfies readonly ToolResultSummaryEntry[];

export type ToolResultRendererId = (typeof TOOL_RESULT_ENTRIES)[number]["id"];

export function findToolResultEntry(name: string): (typeof TOOL_RESULT_ENTRIES)[number] | undefined {
  return TOOL_RESULT_ENTRIES.find((entry) => entry.matches(name));
}

/** Read (and Codex's `image_view`) has a native body, so no entry here. */
function picturesTrait(name: string): ToolResultSummaryEntry["pictures"] {
  const entry: ToolResultSummaryEntry | undefined = findToolResultEntry(name);
  return entry?.pictures ?? (normalizeToolName(name) === "Read" ? readPictures : undefined);
}

/** Whether a tool's cards can be nothing but pictures. */
export function returnsPictures(name: string): boolean {
  return !!picturesTrait(name);
}

export function holdsOnlyPictures(call: ToolActivityCall): HoldsPictures {
  return picturesTrait(call.name)?.(call) ?? false;
}

/** Header line from the tool's result, or null when no renderer applies or
 * the result is not readable yet (pending, wrong shape). A cut preview is
 * never summarized as if it were whole, even when it parses: without a
 * `summarizeCut` the header keeps the default argument detail. */
export function toolResultSummary(call: ToolActivityCall): string | null {
  const entry: ToolResultSummaryEntry | undefined = findToolResultEntry(call.name);
  const summarize = toolResultNeedsInspector(call.resultMeta) ? entry?.summarizeCut : entry?.summarize;
  return summarize?.(call) ?? null;
}
