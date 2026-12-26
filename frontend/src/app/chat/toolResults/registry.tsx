/**
 * Per-tool result renderers (TASK-1519 first, TASK-1556 for the rest).
 *
 * Each renderer turns one tool's result into a readable body. It only reads
 * what the tool already returned and never changes the bot-facing payload. A
 * tool with no renderer, or a result its renderer cannot parse, keeps the
 * generic JSON body (`fallback`). Matching and header summaries live in
 * `summaries.ts`; this map supplies the Body for every id declared there.
 */

import type React from "react";
import RecallToolBody from "../RecallToolBody";
import SecretShowBody from "../SecretShowBody";
import InterBotReply from "../InterBotReply";
import PlaygroundArtifactCard from "../PlaygroundArtifactCard";
import SecretRequestCard from "../SecretRequestCard";
import UiNavigateChip from "../UiNavigateChip";
import type { ToolActivityCall } from "../activity/agentActivity";
import { isMcpStyleToolName, normalizeToolName } from "../toolPresentation";
import { MessageByIdBody, MessageListBody, MessagesContextBody, MessagesFindBody } from "./MessageBodies";
import { BotsAvailableBody } from "./BotsBodies";
import { DeliveryBody, OpsJobBody } from "./OpsBodies";
import { ApprovalsBody, DeliveryGetBody, DeliveryListBody, HouseBody, OperationsBody, QuiesceAckBody, WakeupBody } from "./ControlBodies";
import { ContextHealthBody, ContextResetBody, SelfModelBody, SelfRecapBody, SelfTailBody, SessionsBody, SystemPromptBody } from "./AgentBodies";
import { ActivityBody, InitiativeBody, ToolCallsBody } from "./TraceBodies";
import { MonitorsBody, NotificationsBody, NotifyBody } from "./AlertBodies";
import { CompactBody, ForwardBody, RouteBody } from "./RelayBodies";
import { ToolSearchBody } from "./ToolSearchBody";
import type { ToolResultBodyProps } from "./bodyProps";
import { TaskBoardBody, TaskListBody, TaskReadBody } from "./TaskBodies";
import { WorkingMemoryBody, WorkingMemoryWriteBody } from "./WorkingMemoryBody";
import { findToolResultEntry, type ToolResultRendererId } from "./summaries";
import { ProjectResultBody, StepWriteBody, TaskReviewBody, TaskWriteBody } from "./TaskReceiptBodies";
import { BrowserBody } from "./BrowserBodies";
import {
  AnnouncementBody, MediaAddBody, MediaHistoryBody, MediaLookupBody, MediaPipelineBody, MediaQueueBody, MediaStatsBody,
  LookAtBody, ProfileBody, SpeakersBody,
} from "./MediaHomeBodies";
import {
  AttachmentBody, CrawlPageBody, GeneratedImageBody, SpeechBody, WebSearchResultBody,
} from "./WebMediaBodies";

/** Body per renderer id. Look up with `TOOL_RESULT_BODIES[toolResultRendererId(name)]`
 * so the component reference comes from this static map, not a call. */
export const TOOL_RESULT_BODIES: Readonly<Record<ToolResultRendererId, React.ComponentType<ToolResultBodyProps>>> = {
  context_recall: RecallToolBody,
  secret_show: SecretShowBody,
  tasks_board: TaskBoardBody,
  working_memory_list: WorkingMemoryBody,
  working_memory_write: WorkingMemoryWriteBody,
  tasks_list: TaskListBody,
  tasks_get: TaskReadBody,
  tasks_get_context: TaskReadBody,
  messages_find: MessagesFindBody,
  messages_context: MessagesContextBody,
  messages_get_by_id: MessageByIdBody,
  message_list: MessageListBody,
  bots_send_message: DeliveryBody,
  ops_job: OpsJobBody,
  bots_list_available: BotsAvailableBody,
  tool_search: ToolSearchBody,
  tasks_write: TaskWriteBody,
  tasks_reviews: TaskReviewBody,
  steps_write: StepWriteBody,
  projects: ProjectResultBody,
  browser: BrowserBody,
  web_search: WebSearchResultBody,
  crawl_page: CrawlPageBody,
  attachment_get: AttachmentBody,
  speech_generate: SpeechBody,
  generate_image: GeneratedImageBody,
  media_lookup: MediaLookupBody,
  media_pipeline_status: MediaPipelineBody,
  media_queue: MediaQueueBody,
  media_history: MediaHistoryBody,
  media_library_stats: MediaStatsBody,
  media_add: MediaAddBody,
  home_audio_devices: SpeakersBody,
  home_audio_job: AnnouncementBody,
  home_look_at: LookAtBody,
  profile: ProfileBody,
  bots_deliveries_list: DeliveryListBody,
  bots_delivery_get: DeliveryGetBody,
  schedule_wakeup: WakeupBody,
  ops_list_operations: OperationsBody,
  ops_approvals: ApprovalsBody,
  self_house: HouseBody,
  ops_quiesce_ack: QuiesceAckBody,
  agent_context_health: ContextHealthBody,
  agent_context_reset: ContextResetBody,
  sessions: SessionsBody,
  self_model: SelfModelBody,
  self_system_prompt: SystemPromptBody,
  self_tail: SelfTailBody,
  self_recap: SelfRecapBody,
  tool_calls: ToolCallsBody,
  activity_get: ActivityBody,
  initiative_state: InitiativeBody,
  monitors: MonitorsBody,
  notifications_list: NotificationsBody,
  notify_user: NotifyBody,
  bots_route_message: RouteBody,
  self_fwd: ForwardBody,
  agent_context_compact: CompactBody,
};

/** Drawn under the tool's body at every density, because the reader needs it
 * even when the card is folded. Each one draws nothing until it has something. */
export const TOOL_FOOTERS: Readonly<Record<string, React.ComponentType<{ call: ToolActivityCall }>>> = {
  bots_send_message: InterBotReply,
  playground_send: PlaygroundArtifactCard,
  secret_request: SecretRequestCard,
  ui_navigate: UiNavigateChip,
};

/** Key into `TOOL_FOOTERS`, for tools a server provides. */
export function toolFooterId(name: string): string {
  return isMcpStyleToolName(name) ? normalizeToolName(name) : "";
}

export function toolResultRendererId(name: string): ToolResultRendererId | undefined {
  return findToolResultEntry(name)?.id;
}
