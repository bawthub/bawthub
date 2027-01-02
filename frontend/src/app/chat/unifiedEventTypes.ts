/**
 * Unified SSE event types emitted by llm-bawt / the agent bridges and consumed
 * by useUnifiedEventStream (and a few sibling hooks). Extracted from
 * useUnifiedEventStream.ts to keep that file within the chat-module line budget;
 * the hook re-exports these so existing importers are unchanged.
 */
import type { TokenUsage } from "./useChatStore";
import type { TurnCompaction } from "./messageTypes";
import type { UsageBalance } from "./useUsage";
import type { ChangedFilesSummary } from "./changedFiles/types";

export interface ToolStartEvent {
  _type: "tool_event";
  event: "tool_start";
  turn_id: string;
  /** User-message UUID this turn was triggered by (server-authoritative).
   *  When present, the client should key activity under this id directly
   *  instead of relying on local stream-state heuristics. */
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  tool_name: string;
  arguments: Record<string, unknown>;
  call_id: string;
  /** SDK tool_use id (toolu_…), distinct from the OpenAI-shape call_id.
   *  Stamped onto the activity card so the inline AskUserQuestion picker
   *  can pair the live card to its pending-question row by tool_use_id —
   *  the same key the reload path uses (TASK-269). */
  tool_use_id?: string | null;
  /** SDK parent_tool_use_id — the tool_use_id of the spawning Agent/Workflow
   *  call when this tool ran inside a sub-agent, else null for top-level calls.
   *  Lets the UI nest this card under its parent Agent card (TASK-344). */
  parent_tool_use_id?: string | null;
  iteration: number;
  /** Backend that produced this tool event ("claude-code", "codex").
   *  Used by the tool render registry to dispatch on
   *  (provider, tool_name) so each harness can show its native shape
   *  rather than being aliased to Claude's tool taxonomy. */
  provider?: string | null;
  ts: number;
  /** Chars of assistant text emitted before this tool fired. Drives the
   *  interleaved transcript live (without it, interleaving only appears after
   *  a reload via the /v1/tool-calls history path). */
  text_offset?: number | null;
  /** TASK-3118: reasoning units emitted before this tool fired. */
  reasoning_offset?: number | null;
  /** TASK-1095: a `tool_executing` event will mark the real execution start. */
  exec_tracked?: boolean;
  /** TASK-3378: display-only row shown before the model finishes the args. */
  pending?: boolean;
  /** TASK-3670: draft number of a pending row's partial args (newest wins). */
  args_seq?: number;
  /** TASK-2110: provider id of the LLM response that requested this call. */
  response_id?: string | null;
}

/** TASK-2110: the merged durable record of one LLM response (upserted live,
 *  including tool-less responses). Same shape as history `responses[]` rows. */
export interface LlmResponseEvent {
  _type: "llm_response";
  turn_id: string;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id?: string;
  ts?: number;
  response_id: string;
  host_parent?: string | null;
  ordinal?: number;
  model?: string | null;
  usage?: Record<string, number>;
  usage_state?: "provisional" | "partial" | "final";
}

/** TASK-1095: the backend began executing this call (queue wait is over). */
export interface ToolExecutingEvent {
  _type: "tool_event";
  event: "tool_executing";
  turn_id: string;
  bot_id: string;
  tool_name: string;
  call_id: string;
  tool_use_id?: string | null;
  ts: number;
}

/** TASK-5024: a pending row's call will never start (the model's response failed
 *  or was replaced before it was whole), so the row goes away. */
export interface ToolWithdrawnEvent {
  _type: "tool_event";
  event: "tool_withdrawn";
  turn_id: string;
  bot_id: string;
  tool_name: string;
  call_id: string;
  tool_use_id?: string | null;
  ts: number;
}

export interface ToolEndEvent {
  _type: "tool_event";
  event: "tool_end";
  turn_id: string;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  tool_name: string;
  call_id: string;
  result: unknown;
  result_meta?: unknown;
  /** Tool failed (SDK ToolResultBlock.is_error). Drives the red card outline. */
  is_error?: boolean;
  /** SDK tool_use id + parent id (see ToolStartEvent). Carried on tool_end too
   *  so a reconnect that only catches the end can still nest the card under its
   *  parent Agent (TASK-344). */
  tool_use_id?: string | null;
  parent_tool_use_id?: string | null;
  iteration: number;
  provider?: string | null;
  /** TASK-483: media this tool call produced (Playwright screenshots),
   *  enriched server-side to the SAME snake_case shape as /v1/history
   *  attachments ({asset_id, kind, mime_type, width, height, urls}), so it
   *  flows through `normalizeHistoryAttachment` and the tool card can render
   *  the thumbnail inline the moment the tool finishes — instead of only in
   *  the end-of-turn grid after a reload. */
  attachments?: unknown[] | null;
  ts: number;
}

export interface FileChangedEvent {
  _type: "file_changed";
  turn_id: string;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  tool_name?: string | null;
  tool_use_id?: string | null;
  file: ChangedFilesSummary["files"][number];
  /** Canonical cumulative summary after the durable upsert. */
  summary: ChangedFilesSummary;
  ts: number;
}

export interface InterBotDeliveryEvent {
  _type: "inter_bot_delivery";
  delivery_id: string;
  status: "QUEUED" | "STEERING" | "DISPATCHING" | "DELIVERED" | "FAILED" | "CANCELLED";
  sender_bot_id: string;
  target_bot_id: string;
  bot_id: string;
  user_id: string;
  turn_id?: string | null;
  target_turn_id?: string | null;
  /** Server-owned origin marker; inter-bot deliveries also have user-message IDs. */
  ordinary_chat?: boolean;
  /** Trigger identity is not an origin marker; inter-bot deliveries may carry it too. */
  user_message_id?: string | null;
  session_id?: string | null;
  delivery_mode?: "steer" | "turn" | string | null;
  /** Server-owned contract: async send returns a receipt; waited returns the target reply. */
  reply_mode?: "async" | "waited" | null;
  session_policy?: string | null;
  attempt_count: number;
  next_retry_at?: string | null;
  last_error?: string | null;
  /** The target turn started, then the user stopped it; DELIVERED is not a successful completion. */
  stopped_after_start?: boolean;
  /** FAILED only: the target had the message and its turn broke, so it isn't "not delivered". */
  failed_after_start?: boolean;
  project_id?: string | null;
  task_id?: string | null;
  message_kind?: string | null;
  /** Set when a server-owned retry (manual, or automatic after an app restart) created this delivery. */
  retry_of_delivery_id?: string | null;
  /** TASK-1300: a DELIVERED steer whose command may not have run (never re-sent). */
  steer_uncertain?: { generation: number; reason: string } | null;
  /** TASK-1300: the row's commit-ordered revision; a lower one is a stale snapshot. */
  revision?: number;
  /** TASK-1676: why a QUEUED row waits (`parseWaitReason`). */
  wait_reason?: unknown;
  /** TASK-4004: a waiting bot or system message's bubble (`parseHeldMessage`). */
  held_message?: unknown;
  /** TASK-4901: QUEUED only. The user's messages that were added to this one, and its whole text and files. */
  joined?: { message_ids: string[]; text: string; attachments?: unknown } | null;
  ts: number;
}

export interface TurnStartEvent {
  _type: "turn_start";
  turn_id: string;
  /** User-message UUID that triggered this turn (server-authoritative).
   *  Since TASK-357 this is the canonical UUID the originating window already
   *  minted, so a receiving window can key the bubble by it and the
   *  originating window's own optimistic bubble de-dupes against it. */
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  /** Canonical persisted assistant-row UUID for server-originated turns. */
  assistant_message_id?: string | null;
  /** TASK-709: durable session UUID this turn belongs to. Present for
   *  agent-backend turns bound to an active/explicit thread; null for
   *  continuous (non-thread-scoped) turns or when the emit-time resolver
   *  couldn't determine the session. Used to route an externally initiated
   *  turn to the correct BawtHub thread without a follow-up history fetch:
   *  match currently-displayed session → adopt inline; mismatch → mark that
   *  thread active/unread instead. Null falls back to the pre-TASK-709
   *  behavior (adopt as-is), keeping older event producers compatible. */
  session_id?: string | null;
  /** TASK-3888: "side" for a side chat's turn; missing means Main. */
  lane?: string | null;
  /** TASK-358: the user message role/content/attachments, so a SECOND window
   *  with no prior bubble for this turn can render the USER BUBBLE live (not
   *  just the "bot is active" rail). Optional for backward-compat with a
   *  pre-TASK-358 backend that emits only the activity fields. `role` is
   *  always "user" when present. `attachments` uses the SAME snake_case shape
   *  as /v1/history rows, so it flows through `normalizeHistoryAttachment`. */
  role?: "user";
  content?: string | null;
  /** Snake-case backend presentation envelope for the triggering author. */
  author?: unknown;
  /** Executing bot envelope for the live assistant projection. */
  assistant_author?: unknown;
  attachments?: unknown[] | null;
  /** A scheduled run's origin, the same envelope as a history row's. */
  scheduler?: unknown;
  /** When the user sent the message, if a delivery carried it. */
  sent_at?: number | null;
  ts: number;
}

export interface TurnUsageEvent {
  _type: "turn_usage";
  turn_id: string;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  model?: string | null;
  token_usage: TokenUsage;
  ts: number;
}

export interface TurnCompleteEvent {
  _type: "turn_complete";
  /** Set in the page, never on the wire: until this event, the chat showed the
   *  turn as running under its user message. */
  was_shown_running?: boolean;
  /** Set in the page, never on the wire: rebuilt from the turn's saved row
   *  because the live event was missed, so its tool calls and reasoning may
   *  have been missed too. */
  from_saved_row?: boolean;
  turn_id: string;
  /** Canonical persisted assistant-row UUID for server-originated turns. */
  assistant_message_id?: string | null;
  /** Who wrote the reply's text when it isn't the bot: the app's failure note or
   *  receipt (TASK-4791). Missing means the bot. */
  assistant_author?: unknown;
  bot_id: string;
  user_id: string;
  /** TASK-709: durable session UUID for this turn — matches the value carried
   *  on the corresponding turn_start. Present for thread-bound agent turns;
   *  null for continuous turns or the reap path (recovered stale open turns
   *  where deriving session would cost a DB round-trip). Receiving windows
   *  pair (bot_id, session_id, turn_id) to finalize the correct thread; null
   *  falls back to per-bot activeTurns cleanup by turn_id (current behavior). */
  session_id?: string | null;
  /** TASK-3888: "side" for a side chat's turn; missing means Main. */
  lane?: string | null;
  status: "completed" | "timeout" | "cancelled" | "error";
  /** TASK-269: why the turn ended. "question" means it asked an AskUserQuestion
   *  and ended cleanly — the persisted question stays awaiting, so it must NOT
   *  be cleared here. TASK-790 adds "upstream_error" for bridge/SDK terminal
   *  failures (watchdog timeout, CLI crash, provider dead-air). */
  end_reason?: "stop" | "question" | "error" | "aborted" | "upstream_error" | string | null;
  /** TASK-790: raw upstream failure reason on error terminals (e.g.
   *  "claude-code error: No SDK messages for 300.0s — CLI may be hung").
   *  Null/absent on clean completions. */
  error_text?: string | null;
  question_id?: string | null;
  animation?: string | null;
  /** Upstream SDK token usage for this turn (claude_code, etc.). Optional —
   *  only present when the backend can extract it from the upstream result. */
  token_usage?: TokenUsage | null;
  /** Catalog alias of the model that ran this turn — matches the persisted
   *  turn-log `model` and the /v1/models pricing key. Used to cost the turn. */
  model?: string | null;
  /** The reply claims work but the turn recorded no tool call. Absent otherwise. */
  no_tools_recorded?: boolean | null;
  /** TASK-779: server-authoritative final assistant text for
   *  nonstream/inter-bot turns. Populated by the nonstream success emit path
   *  (`background_service.py` ~line 780); NOT sent for cancelled/error/local
   *  streaming turns. `commitServerOriginatedTurn` uses this as a fallback
   *  when `partialResponseByUserMsgId` is empty at finalize — i.e., when the
   *  aggregate `text_delta` that was supposed to seed the partial never
   *  arrived (packed flush, filter race, subscriber gap). Local-stream turns
   *  keep committing from partials as before because the finalize handler
   *  runs their own committed path, not the server-originated one. */
  response_text?: string | null;
  /** TASK-3198: the turn-log list row this turn produced (same fields as
   *  /api/chat/turn-logs), so live views merge it instead of re-reading. */
  turn_log?: Record<string, unknown> | null;
  /** TASK-661: files this turn changed. Same shape the turn-log record carries,
   *  so live-stream and hard-refresh render the identical summary. */
  changed_files?: ChangedFilesSummary | null;
  /** Agent-generated media for this reply, enriched to the same attachment
   *  envelope returned by history. Lets live turns render screenshots without
   *  forcing a final history refresh. */
  attachments?: unknown[] | null;
  /** Committed provider credit. Remote balance APIs send refresh=true instead
   * of inventing a remaining amount; readers fetch the provider after this. */
  balance_update?: {
    provider: string;
    access_path_key: string;
    balance: UsageBalance | null;
    updated_at: number;
    refresh?: boolean;
  } | null;
  ts: number;
}

/**
 * Emitted by any bridge (claude-code / codex) when a session
 * has been reset — via the `/new` slash command or the `session.reset`
 * RPC.  Lets the UI react deterministically instead of racing
 * turn_complete timing.
 *
 * `text` carries the confirmation message ("Session reset. Ready for a
 * new conversation.") so the handler can render it as a synthetic
 * assistant message when no HTTP stream is active for the bot.
 * See TASK-249 and `handleSessionReset`.
 */
export interface SessionResetEvent {
  _type: "session_reset";
  bot_id: string;
  user_id: string;
  session_key?: string | null;
  had_session?: boolean;
  text?: string | null;
  provider?: string | null;
  ts: number;
}

/**
 * Emitted by llm-bawt when the claude-code bridge has paused on an
 * interactive tool call (currently only the SDK's built-in `AskUserQuestion`)
 * and is awaiting the user's answer.  The originating tab also receives the
 * matching `tool.await_result` sidecar on its `/api/chat` SSE stream, but
 * this unified-stream copy lets *other* tabs (and a refresh after the
 * pause) see the pending picker.  Resolved by POST /api/chat/questions/:id/answer
 * with the user's selection; the answer either resolves the live tool call or
 * starts a continuation after the wait expires.
 */
export interface ToolAwaitResultEvent {
  _type: "tool_await_result";
  turn_id: string;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  tool_use_id: string;
  tool_name: string;
  arguments: unknown;
  session_key?: string | null;
  provider?: string | null;
  live_deadline?: string | null;
  ts: number;
}

/**
 * Emitted by llm-bawt's POST /v1/chat/questions/{id}/answer endpoint right
 * after it records the user's answer.  Other tabs/windows use this
 * to drop their copy of the pending picker without waiting for the bridge's
 * TOOL_END to flow back through Redis.  Carries the final status so the UI
 * can show the right post-answer affordance (answered / skipped / abandoned).
 */
export interface ToolAwaitResolvedEvent {
  _type: "tool_await_resolved";
  bot_id: string;
  user_id: string;
  tool_use_id: string;
  turn_id?: string | null;
  status: "answered" | "skipped" | "abandoned" | "superseded" | "unanswered";
  answer?: string | null;
  ts: number;
}

/** TASK-269: a deferred AskUserQuestion was answered (canonical). Other tabs
 *  clear the picker; the continuation turn arrives as a normal turn_start. */
export interface QuestionAnsweredEvent {
  _type: "question_answered";
  bot_id: string;
  user_id: string;
  question_id: string;
  turn_id?: string | null;
  answer?: string | null;
  ts: number;
}

/**
 * TASK-305: an approval-gated tool policy matched a tool the model tried to
 * run. The bridge denied the call and ended the turn; the app persisted a
 * tool_approval_requests row. This unified-stream copy lets every open tab (and
 * a refresh after the pause) render the inline Approve/Deny card. The card is
 * matched to its gated tool-call by `request_id` (which IS the original blocked
 * call's tool_use_id). Resolved by POST /api/chat/approvals/{id}/resolve, which
 * grants the bridge a one-shot allow AND returns the continuation the client
 * dispatches so the model re-attempts the now allow-listed call.
 */
export interface ToolApprovalRequiredEvent {
  _type: "tool_approval_required";
  turn_id: string;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  /** Durable approval-request primary key. */
  request_id: string;
  /** Original SDK tool-use id; distinct from MCP approval request IDs. */
  tool_use_id?: string | null;
  tool_name: string;
  arguments: unknown;
  effect?: unknown;
  /** Human-legible command/target the matcher tested (e.g. the Bash command). */
  subject?: string | null;
  /** Short normalized label for the operation (e.g. "bawthub › make rebuild-prod"). */
  label?: string | null;
  /** Policy's approval_prompt (or a default), shown verbatim on the card. */
  prompt?: string | null;
  severity?: "low" | "medium" | "high" | "critical" | string | null;
  policy_id?: string | null;
  session_key?: string | null;
  provider?: string | null;
  /** TASK-2920: an approver bot decides it; the person gets no bell row or popup. */
  delegated?: boolean | null;
  ts: number;
}

/**
 * TASK-305: an approval request was resolved (approved/denied) — possibly on
 * another tab. Every tab drops its copy of the card. The continuation turn (on
 * approve) arrives on its own via the normal turn_start/turn_complete flow.
 */
export interface ApprovalResolvedEvent {
  _type: "approval_resolved";
  bot_id: string;
  user_id: string;
  request_id: string;
  turn_id?: string | null;
  status: "approved" | "denied" | string;
  /** MCP-only terminalization of the original SDK tool card. */
  tool_use_id?: string | null;
  /** Absent while the outcome is still pending (an approved ops_run awaiting
   *  admission): record the decision, keep the card open. */
  result?: unknown;
  is_error?: boolean | null;
  execution_state?: string | null;
  /** TASK-1609: who resolved it, read from the persisted row. `resolved_by_bot`
   *  is set only when an approve_ops holder decided (`resolved_via` "bot_grant"). */
  resolved_by?: string | null;
  resolved_via?: string | null;
  resolved_by_bot?: string | null;
  resolution_message?: string | null;
  ts: number;
}

/**
 * TASK-306: an approval was required but its durable row could NOT be recorded
 * (e.g. DB outage), so it will never reach the user as an actionable card. We
 * surface it as a notification instead of letting the failure vanish silently —
 * "errors should not happen in a vacuum."
 */
export interface ToolApprovalPersistFailedEvent {
  _type: "tool_approval_persist_failed";
  turn_id?: string | null;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  request_id: string;
  tool_name: string;
  detail: string;
  ts: number;
}

/**
 * TASK-305: emitted on the continuation turn when a previously gated tool is
 * re-attempted and consumes a live one-shot grant. The bridge — the single
 * source of truth for "this ran with prior authorization" — flags the exact
 * re-attempt by its NEW tool_use_id (distinct from the original gated call).
 * The client marks that tool card with the gold/lock affordance; it never
 * re-derives this fact (doing so would duplicate the bridge's subject→grant_key
 * hashing).
 */
export interface ToolPreapprovedEvent {
  _type: "tool_preapproved";
  turn_id: string;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  /** The re-attempt's SDK tool_use id — the card to mark pre-approved. */
  tool_use_id: string;
  tool_name?: string | null;
  policy_id?: string | null;
  severity?: string | null;
  provider?: string | null;
  ts: number;
}

/**
 * TASK-344: sub-agent lifecycle events. Emitted when the Claude Code SDK
 * spawns sub-agents via the Agent or Workflow tool. Linked to the parent
 * Agent tool card by `tool_use_id` (the SDK tool_use id of the Agent call).
 */
export interface SubagentStartedEvent {
  _type: "subagent_started";
  turn_id: string;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  task_id: string;
  description: string;
  task_type?: string | null;
  tool_use_id?: string | null;
  provider?: string | null;
  ts: number;
}

export interface SubagentProgressEvent {
  _type: "subagent_progress";
  turn_id: string;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  task_id: string;
  description?: string | null;
  last_tool_name?: string | null;
  status?: string | null;
  usage?: import("./activity/subagentUsage").SubagentUsage | null;
  failure?: import("./activity/agentActivity").SubagentFailure | null;
  tool_use_id?: string | null;
  provider?: string | null;
  ts: number;
}

export interface SubagentDoneEvent {
  _type: "subagent_done";
  turn_id: string;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  task_id: string;
  status: "completed" | "failed" | "stopped" | "timed_out";
  summary?: string | null;
  usage?: import("./activity/subagentUsage").SubagentUsage | null;
  failure?: import("./activity/agentActivity").SubagentFailure | null;
  tool_use_id?: string | null;
  provider?: string | null;
  ts: number;
}

/** Transient model-call phase, never persisted as assistant text. */
export type UpstreamPhase = "waiting_model" | "reasoning" | "compacting" | "stalled" | "retrying" | "reconnecting" | "waiting_background" | "streaming";

export interface UpstreamStatusEvent {
  _type: "upstream_status";
  turn_id: string;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  text: string;
  /** Absent on legacy reconnecting/recovered events. */
  phase?: UpstreamPhase;
  since?: number;
  model?: string | null;
  context_tokens?: number | null;
  /** The model runs on the user's own server. */
  self_hosted?: boolean | null;
  state: "reconnecting" | "recovered" | string;
  attempt?: number | null;
  next_attempt?: number | null;
  max_attempts?: number | null;
  transport?: string | null;
  fallback_transport?: string | null;
  stall_phase?: string | null;
  productive_idle_seconds?: number | null;
  elapsed_seconds?: number | null;
  provider?: string | null;
  /** Set on the phase that ends a compaction, as soon as the SDK reports it. */
  compaction_outcome?: "success" | "failed" | null;
  /** Every compaction of the turn so far, in order. */
  compactions?: TurnCompaction[] | null;
  ts: number;
}

/** TASK-286: a coalesced chunk of assistant response TEXT, published to the
 *  unified stream (in addition to the ephemeral HTTP body) so a refreshed or
 *  secondary client recovers and keeps streaming the text alongside tool
 *  calls. Only agent backends (claude-code / codex) emit these — the path
 *  whose text previously had no durable/resumable channel.
 *
 *  `text_offset` is the number of assistant chars emitted BEFORE this delta,
 *  so the client can splice it at the right position (and dedupe a replayed /
 *  overlapping delta) regardless of arrival order vs the cold-reload partial
 *  fetch (resumeScan → /v1/turn-logs). */
export interface TextDeltaEvent {
  _type: "text_delta";
  turn_id: string;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  delta: string;
  text_offset: number;
  ts: number;
}

/** TASK-506: a chunk of model reasoning ("thinking"), published to the unified
 *  stream so a refreshed / secondary client keeps the collapsible reasoning lane
 *  GROWING live instead of freezing at the cold-reload seed (resumeScan →
 *  turn_logs.reasoning) until turn_complete backfills it.
 *
 *  `reasoning_offset` is the number of reasoning chars emitted BEFORE this delta
 *  (parallels TextDeltaEvent.text_offset), so the client splices it at the right
 *  position and dedupes a replayed/overlapping delta against the seed. Optional
 *  because a backend that predates the offset stamp omits it — the client falls
 *  back to append in that case. */
export interface ReasoningDeltaEvent {
  _type: "reasoning_delta";
  turn_id: string;
  trigger_message_id?: string | null;
  bot_id: string;
  user_id: string;
  delta: string;
  reasoning_offset?: number | null;
  ts: number;
}
