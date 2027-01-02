"use client";

import { create } from "zustand";
import { capEntries } from "@/lib/capEntries";
import { hasLockedReader } from "./viewport/lockedReaders";
import { mergeSubagent } from "./activity/subagentUsage";
import { type ToolActivityCall, type SubagentInfo, upsertStreamingToolCall, mergeActivityCalls, mergeToolStatus, resolveToolStatus, interruptTerminalToolCalls } from "./activity/agentActivity";
import { isUnresolvedTurnBucket } from "./activity/orphanActivity";
import { mergeToolResultMeta } from "./activity/toolResultApi";
import type { ChangedFilesSummary } from "./changedFiles/types";
import type { LiveChangedFilesTurn } from "./changedFiles/liveChangedFiles";
import { installLiveChangedFilesSlice } from "./changedFiles/installLiveChangedFilesSlice";
import type { MessageAuthor } from "./messageAuthor";
import {
  mergeStoredMessageAuthor,
  refreshMessageAuthorPresentation,
  type MessageAuthorEntityType,
} from "./messageAuthor";

// ---- Types ----------------------------------------------------------------

import type { Message, MessageAttachment, TokenUsage } from "./messageTypes";
export type { Message, MessageAttachment, TokenUsage } from "./messageTypes";
export { imageAttachments } from "./messageTypes";
import { deduplicateMessages, sortMessages } from "./history/messageMerge";
import { toEpochSeconds } from "@/lib/dates";
import { toolHostIds } from "./assistantFollowUps";
export { deduplicateMessages, sortMessages } from "./history/messageMerge";

export interface BotChatState {
  messages: Message[];
  activityByMessageId: Record<string, ToolActivityCall[]>;
  /** True iff more messages exist older than `oldestTimestamp`. Drives the
   *  "Load older messages" affordance + the upward auto-load on scroll. */
  hasMore: boolean;
  /** Mirror of `hasMore` for symmetric reads. Always kept identical. */
  hasMoreOlder: boolean;
  /** True iff more messages exist newer than `newestTimestamp`. Drives the
   *  forward auto-load when the user scrolls down past the loaded window
   *  after a deep-link landing on a non-tail message. False on the legacy
   *  "load from newest" path because that path is anchored at the live tail
   *  by definition. */
  hasMoreNewer: boolean;
  oldestTimestamp: number | null;
  /** Newest loaded-message timestamp. Used as the `?after=` cursor for
   *  forward pagination. Null when no messages are loaded. */
  newestTimestamp: number | null;
  historyUsesUserFilter: boolean;
  historyLoaded: boolean;
  /** The conversation `messages` was filled from; null for the main chat (TASK-5066). */
  historyThreadId: string | null;
  activeStreamMessageId: string | null;
  /** Last user message ID from a stream (for late-arriving tool events) */
  lastStreamUserMsgId: string | null;
  /** turn_id → message_id mapping for routing SSE tool events */
  turnToMessageId: Record<string, string>;
  /** user_msg_id → partial assistant response from turn-log (resume case).
   *  Read by InFlightBubble when no live stream is active for the message.
   *  Cleared on turn_complete / setMessages reload. */
  partialResponseByUserMsgId: Record<string, string>;
  /** TASK-360 (P4): user_msg_id → partial model reasoning ("thinking") from the
   *  turn-log, so a cold reload mid-turn recovers already-produced reasoning.
   *  Same lifecycle as partialResponseByUserMsgId (cleared together). */
  partialReasoningByUserMsgId: Record<string, string>;
  /** TASK-506: user_msg_id → epoch-ms start time of a RESUMED in-flight turn,
   *  seeded from turn_logs.created_at. The live path gets startedAt from the
   *  ActiveStream; the resume path has no stream, so this is the only clock the
   *  elapsed pill can tick against. Its PRESENCE also marks the turn in-flight
   *  at zero content, so the thinking bubble + dots show before any prose or
   *  reasoning has flushed. Same lifecycle as the partials (cleared together). */
  partialStartedAtByUserMsgId: Record<string, number>;
  /** TASK-344: sub-agent state keyed by parent tool_use_id → SubagentInfo[]. */
  subagentsByToolUseId: Record<string, SubagentInfo[]>;
}

export interface TurnCompletionRecord {
  turnId: string;
  botId: string;
  userId: string;
  status: "completed" | "timeout" | "cancelled" | "error";
  animation?: string | null;
  /** Upstream SDK token usage for this turn, when forwarded by the backend. */
  tokenUsage?: TokenUsage | null;
  /** TASK-661: per-turn changed-file summary, carried forward across the
   *  turn_complete-before-commit race exactly like tokenUsage. */
  changedFiles?: ChangedFilesSummary | null;
  /** Agent-generated media carried across the same completion-before-commit
   *  race so screenshots render live, not only after history reload. */
  attachments?: MessageAttachment[] | null;
  /** TASK-3198: the event's turn-log list row, for the Tasks timeline. */
  turnLog?: Record<string, unknown> | null;
  ts: number;
  receivedAt: number;
}

const DEFAULT_BOT_STATE: BotChatState = {
  messages: [],
  activityByMessageId: {},
  hasMore: false,
  hasMoreOlder: false,
  hasMoreNewer: false,
  oldestTimestamp: null,
  newestTimestamp: null,
  historyUsesUserFilter: true,
  historyLoaded: false,
  historyThreadId: null,
  activeStreamMessageId: null,
  lastStreamUserMsgId: null,
  turnToMessageId: {},
  partialResponseByUserMsgId: {},
  partialReasoningByUserMsgId: {},
  partialStartedAtByUserMsgId: {},
  subagentsByToolUseId: {},
};

// ---- Store interface ------------------------------------------------------

export type SseStatus = "connected" | "reconnecting" | "disconnected";

/** One running turn. Unknown values are null, never guessed. */
export interface LiveTurnInfo {
  sessionId: string | null;
  /** The user message this turn answers in the transcript. */
  userMessageId: string | null;
  assistantMessageId: string | null;
}

const UNKNOWN_LIVE_TURN: LiveTurnInfo = { sessionId: null, userMessageId: null, assistantMessageId: null };

/** Known values win over missing ones, whichever arrived first. */
function mergeLiveTurnInfo(prior: LiveTurnInfo, next: Partial<LiveTurnInfo> = {}): LiveTurnInfo {
  const merged = {
    sessionId: next.sessionId || prior.sessionId,
    userMessageId: next.userMessageId || prior.userMessageId,
    assistantMessageId: next.assistantMessageId || prior.assistantMessageId,
  };
  return merged.sessionId === prior.sessionId && merged.userMessageId === prior.userMessageId
    && merged.assistantMessageId === prior.assistantMessageId ? prior : merged;
}

function withoutLiveTurns(info: Record<string, LiveTurnInfo>, turnIds: readonly string[]): Record<string, LiveTurnInfo> {
  const rest = { ...info };
  for (const turnId of turnIds) delete rest[turnId];
  return rest;
}

interface ChatStore {
  bots: Record<string, BotChatState>;

  /** Bounded app-level ledger of turn_complete events received from SSE. */
  turnCompletions: Record<string, TurnCompletionRecord>;
  recordTurnCompletion: (event: Omit<TurnCompletionRecord, "receivedAt">) => void;
  clearTurnCompletion: (botId: string, turnId: string) => void;

  /** Per-bot list of in-flight turn_ids, driven by the SSE turn lifecycle
   *  (turn_start adds, turn_complete removes).  Lets the bot bar reflect
   *  active state for turns started by ANY client (other browser tab, CLI,
   *  scheduled job, agent bridge) — not just turns initiated locally via
   *  ChatStreamContext.  A bot is "active" if its array is non-empty.
   *  Tracks individual turn_ids (not just a boolean) so concurrent agent
   *  turns clear independently — the bot stays active until ALL of its
   *  in-flight turns complete. */
  activeTurnsByBot: Record<string, string[]>;
  /** What the window knows about each turn in `activeTurnsByBot`; written and
   *  dropped with it. Read a turn's session or prompt through turns/liveTurns. */
  liveTurnInfo: Record<string, LiveTurnInfo>;
  /** Mark a turn as running. Repeating it adds what was still unknown. */
  addActiveTurn: (botId: string, turnId: string, info?: Partial<LiveTurnInfo>) => void;
  removeActiveTurn: (botId: string, turnId: string) => void;
  /** Drop ALL in-flight turn markers for a bot (e.g. session reset) */
  clearActiveTurns: (botId: string) => void;

  /** In-progress cumulative changed-file summaries, keyed bot → turn. */
  liveChangedFilesByBot: Record<string, Record<string, LiveChangedFilesTurn>>;
  setLiveChangedFiles: (
    botId: string,
    turnId: string,
    summary: ChangedFilesSummary,
    updatedAt: number,
  ) => void;
  clearLiveChangedFiles: (botId: string, turnId?: string) => void;

  /** App-level SSE connection status (written by useUnifiedEventStream) */
  sseStatus: SseStatus;
  setSseStatus: (status: SseStatus) => void;

  /** Get bot state, returning defaults if not yet initialized */
  getBotState: (botId: string) => BotChatState;

  /** Replace messages for a bot (used after initial history load) */
  setMessages: (botId: string, messages: Message[]) => void;

  /** Clear messages for a bot */
  clearMessages: (botId: string) => void;

  /** Append new messages (deduped by ID) */
  appendMessages: (botId: string, messages: Message[]) => void;

  /** Add or update a single message (for stream sync) */
  upsertMessage: (botId: string, message: Message) => void;

  /** Repaint cached messages from a fresh authoritative backend envelope. */
  refreshAuthorPresentation: (
    entityType: MessageAuthorEntityType,
    entityId: string,
    author: MessageAuthor,
  ) => void;

  /** Apply an immediately-saved profile patch without waiting for history sync. */
  patchAuthorPresentation: (
    entityType: MessageAuthorEntityType,
    entityId: string,
    patch: Partial<Pick<MessageAuthor, "displayName" | "color" | "avatar" | "avatarRender">>,
  ) => void;

  /** Set the full activity map for a bot */
  setActivity: (botId: string, activity: Record<string, ToolActivityCall[]>) => void;

  /** Merge activity into existing (for incremental updates) */
  mergeActivity: (botId: string, activity: Record<string, ToolActivityCall[]>) => void;

  /** Upsert a single tool call into a message's activity */
  upsertToolCall: (botId: string, messageId: string, call: Partial<ToolActivityCall> & { messageId: string }) => void;

  /** Update a tool call by callId across all messages for a bot */
  updateToolCallByCallId: (botId: string, callId: string, update: Partial<ToolActivityCall>) => void;

  /** Remove a tool call by callId: it was shown but never sent (TASK-5024). */
  removeToolCall: (botId: string, callId: string) => void;

  /** Update a tool call by SDK tool_use id across all messages for a bot.
   *  Used by the TASK-305 `tool_preapproved` handler to flip the exact
   *  re-attempt card to pre-approved (the unified event carries tool_use_id,
   *  not the OpenAI-shape callId). */
  updateToolCallByToolUseId: (botId: string, toolUseId: string, update: Partial<ToolActivityCall>) => void;

  /** TASK-344: upsert a sub-agent state entry for a given parent tool_use_id. */
  upsertSubagent: (botId: string, toolUseId: string, info: SubagentInfo) => void;

  /** Re-key only raw turn buckets whose known mapping points to this message. */
  reKeyOrphanedActivity: (botId: string, knownMessageIds: Set<string | undefined>, targetMessageId: string) => void;

  /** Re-key activity entries by a mapping (e.g. turn_id → trigger_message_id) */
  reKeyActivityByMapping: (botId: string, mapping: Record<string, string>) => void;

  /** Set the OLDER-side pagination cursor + flag. Legacy single-direction
   *  callers (history load from newest, "Load older messages" button) keep
   *  using this; it leaves the newer-side state untouched.
   *  Mirrors the new value into both `hasMore` (back-compat alias) and
   *  `hasMoreOlder` so future code can read whichever name is clearer at
   *  the call site without divergence. */
  setPagination: (botId: string, hasMore: boolean, oldestTimestamp: number | null) => void;
  /** Set the NEWER-side pagination cursor + flag. Used by the deep-link
   *  landing path and by forward auto-loads triggered when the user
   *  scrolls down past the currently-loaded window. */
  setNewerPagination: (botId: string, hasMoreNewer: boolean, newestTimestamp: number | null) => void;

  setHistoryUsesUserFilter: (botId: string, value: boolean) => void;
  setHistoryLoaded: (botId: string, value: boolean) => void;
  setHistoryThread: (botId: string, threadId: string | null) => void;
  setActiveStreamMessageId: (botId: string, id: string | null) => void;
  setLastStreamUserMsgId: (botId: string, id: string | null) => void;

  /** Remove a message by ID */
  removeMessage: (botId: string, messageId: string) => void;
  /** TASK-3832: messages deleted on the server (a wiped turn, a delete in
   *  another window): drop them, their tool calls and the turn's tool calls. */
  dropRemovedMessages: (botId: string, messageIds: string[], turnId?: string) => void;

  /** Map a turn_id to a message_id (for SSE tool event routing) */
  setTurnMessageMapping: (botId: string, turnId: string, messageId: string) => void;

  /** Clear a single turn_id → message_id mapping */
  clearTurnMessageMapping: (botId: string, turnId: string) => void;

  /** Replace all turn_id → message_id mappings for a bot */
  resetTurnMessageMappings: (botId: string, mapping: Record<string, string>) => void;

  /** Mark remaining "pending" tool activities as "interrupted" for a bot.
   * Called after its turns finish; a missing result must not imply success. */
  resolvePendingActivity: (botId: string) => void;

  /** Set the partial response text for a user message (resume case). Keeps the
   *  live text already past the end of `content`; "" clears. */
  setPartialResponse: (botId: string, userMessageId: string, content: string) => void;
  /** TASK-360 (P4): stash resumed partial reasoning for a user message. */
  setPartialReasoning: (botId: string, userMessageId: string, reasoning: string) => void;
  /** TASK-506: stash a resumed turn's start time (epoch ms, from
   *  turn_logs.created_at) so the elapsed pill can tick and the bubble reads
   *  in-flight at zero content. Cleared with the other partials. */
  setPartialStartedAt: (botId: string, userMessageId: string, startedAt: number) => void;
  /** TASK-286: splice a live text_delta into the partial response at `offset`
   *  (chars before the delta). Offset-aware so it dedupes overlapping/replayed
   *  deltas and never shrinks already-known text, regardless of arrival order
   *  vs the cold-reload partial fetch. */
  mergePartialResponse: (botId: string, userMessageId: string, offset: number, delta: string) => void;
  /** TASK-506: splice a live reasoning ("thinking") delta into the resumed
   *  reasoning buffer so the lane keeps growing on a refreshed/secondary tab.
   *  `offset` is the absolute reasoning-char position (see ReasoningDeltaEvent);
   *  when null/undefined (older backend) it appends. Never shrinks. */
  mergePartialReasoning: (botId: string, userMessageId: string, offset: number | null | undefined, delta: string) => void;
  /** Clear one user message's partial response (e.g. on turn_complete). */
  clearPartialResponse: (botId: string, userMessageId: string) => void;
  /** Clear every partial response for the bot (e.g. /new). */
  clearAllPartialResponses: (botId: string) => void;

  /** Active AskUserQuestion prompts that the claude-code SDK has paused on,
   *  awaiting a user answer.  Keyed by botId → toolUseId → question.
   *  Populated from three sources:
   *    1. The originating chat's `tool.await_result` SSE sidecar chunk.
   *    2. The unified-stream `tool_await_result` event (so other tabs and
   *       backgrounded windows see the same picker).
   *    3. The `/api/chat/pending-questions` hydration call on chat mount
   *       (so a hard refresh / fresh tab restores open pickers).
   *  Cleared on a successful answer POST, on the unified-stream
   *  turn_complete event (which the backend pairs with abandon-for-turn
   *  on the server side), and on session_reset.  See TASK-268. */
  pendingQuestionsByBot: Record<string, Record<string, PendingQuestion>>;
  setPendingQuestion: (botId: string, question: PendingQuestion) => void;
  clearPendingQuestion: (
    botId: string,
    opts?: { toolUseId?: string; turnId?: string },
  ) => void;
  /** Replace the full pending-question map for a bot — used by the
   *  hydration hook so a refresh converges deterministically instead of
   *  merging stale entries. */
  resetPendingQuestions: (
    botId: string,
    questions: PendingQuestion[],
  ) => void;

  /** AskUserQuestion rows that are RESOLVED (answered/skipped/abandoned),
   *  keyed by botId → toolUseId.  Hydrated from
   *  `/api/chat/pending-questions?includeResolved=true` so the inline picker
   *  can render a resolved question READ-ONLY in the transcript.  This is the
   *  authoritative "this question is done" signal — distinct from "no
   *  awaiting row", which can also mean the awaiting row just hasn't loaded
   *  yet (that case must keep showing the live picker, never a read-only
   *  card). */
  resolvedQuestionsByBot: Record<string, Record<string, ResolvedQuestion>>;
  resetResolvedQuestions: (
    botId: string,
    questions: ResolvedQuestion[],
  ) => void;
  /** Add a single resolved question — used the moment the user answers/skips
   *  so the read-only record appears immediately, without waiting for the
   *  next hydration (otherwise the question vanishes until reload). */
  setResolvedQuestion: (botId: string, question: ResolvedQuestion) => void;

  /** TASK-305: open approval-gated tool requests awaiting Approve/Deny, keyed
   *  botId → requestId (== the gated call's tool_use_id). Populated by the
   *  unified `tool_approval_required` event and by hydration; cleared on
   *  resolve, on `approval_resolved` (other tabs), and on session_reset. The
   *  inline ApprovalCard reads this — the single source of truth for "this
   *  gated call is awaiting a decision". */
  pendingApprovalsByBot: Record<string, Record<string, PendingApproval>>;
  setPendingApproval: (botId: string, approval: PendingApproval) => void;
  clearPendingApproval: (
    botId: string,
    opts?: { requestId?: string; turnId?: string },
  ) => void;
  /** Replace the full pending-approval map for a bot — used by the hydration
   *  hook so a refresh converges deterministically. */
  resetPendingApprovals: (
    botId: string,
    approvals: PendingApproval[],
  ) => void;
}

/** Active AskUserQuestion prompt awaiting a user answer.
 *
 *  Populated by ChatStreamContext when it parses a `tool.await_result` SSE
 *  chunk on the originating stream (and by useUnifiedEventStream when the
 *  same event arrives on the unified stream — handy for other tabs).  The
 *  The picker UI reads this and POSTs to /api/chat/questions/:id/answer when
 *  the user picks an option. */
export interface PendingQuestion {
  /** SDK tool_use id — round-trip key matched by the bridge. */
  toolUseId: string;
  /** Always "AskUserQuestion" today, but stored so we can extend later. */
  toolName: string;
  /** Original tool input — for AskUserQuestion this is `{questions: [...]}`. */
  arguments: unknown;
  /** Originating turn (for clearing on turn_complete). */
  turnId: string | null;
  /** Bot routing key the bridge knows this turn by (informational). */
  sessionKey: string | null;
  /** When the await was first observed (epoch ms) — used to drop stale
   *  entries if turn_complete is missed. */
  receivedAt: number;
  /** Absolute bridge-stamped end of the live answer window. */
  liveDeadline?: string | null;
}

/** A resolved AskUserQuestion (answered/skipped/abandoned), used to render a
 *  read-only record of the question in the transcript.  Hydrated from the
 *  server so it is authoritative about resolution. */
export interface ResolvedQuestion {
  toolUseId: string;
  turnId: string | null;
  /** "answered" | "skipped" | "abandoned". */
  status: string;
  /** Original tool input — `{questions: [...]}`. */
  arguments: unknown;
  /** Recorded answer text, if any. */
  answer: string | null;
  /** Canonical structured answer keyed back to each question:
   *  `[{ question_id, selected: [...], other? }]`.  Lets the read-only record
   *  highlight exactly which option(s) the user picked. */
  answerJson?: Array<{ question_id?: string; selected?: string[]; other?: string }> | null;
}

/** resetPendingApprovals keeps a live approval the server snapshot omits for
 *  this long (its DB row may not be committed yet). Callers that rely on a
 *  snapshot to converge must re-check once it lapses (TASK-1363). */
export const APPROVAL_SNAPSHOT_GRACE_MS = 30_000;

/** TASK-305: an open approval-gated tool call awaiting Approve/Deny.
 *
 *  Populated by useUnifiedEventStream when a `tool_approval_required` event
 *  arrives, and by usePendingApprovalsHydration on mount/bot-switch. */
export interface PendingApproval {
  /** Durable approval-request primary key. */
  requestId: string;
  /** Original SDK tool-use id; MCP approval IDs are distinct from it. */
  toolUseId?: string;
  /** Tool that was gated (e.g. "Bash"). */
  toolName: string;
  /** Original tool input (for echoing args if useful). */
  arguments: unknown;
  effect?: unknown;
  /** Human-legible command/target the policy matched (the Bash command, etc.). */
  subject: string;
  /** Short normalized label (e.g. "bawthub › make rebuild-prod"). */
  label: string;
  /** Policy's approval prompt (or a default) — shown verbatim. */
  prompt: string;
  severity: string;
  policyId: string | null;
  /** Originating turn — the parent the continuation turn resumes from. */
  turnId: string | null;
  /** User message that started the gated turn (server-authoritative), used
   *  to deep-link the approval back to its conversation. */
  triggerMessageId?: string | null;
  receivedAt: number;
}

// ---- Decay ----------------------------------------------------------------
// Cap in-memory message + activity state so long agent sessions don't
// bloat the JS heap.  The virtualizer already prunes the DOM; this
// prunes the Zustand state that feeds it.

/** Max messages to retain per bot before decay kicks in. */
const MAX_RETAINED_MESSAGES = 200;

/** How many messages to keep when decay fires (hysteresis avoids
 *  re-trimming on every single new message). */
const DECAY_KEEP_COUNT = 150;

/**
 * If `bot.messages` exceeds `MAX_RETAINED_MESSAGES`, trim to the
 * most recent `DECAY_KEEP_COUNT` and GC associated state maps.
 * Returns the bot unchanged when below threshold.
 */
function decayBot(bot: BotChatState, botId: string): BotChatState {
  if (hasLockedReader(botId) || bot.messages.length <= MAX_RETAINED_MESSAGES) return bot;

  // Keep the newest DECAY_KEEP_COUNT messages (tail of the sorted array).
  const trimmed = bot.messages.slice(-DECAY_KEEP_COUNT);
  const retainedIds = toolHostIds(trimmed);

  // GC activityByMessageId — drop entries for evicted messages.
  let activity = bot.activityByMessageId;
  const activityKeys = Object.keys(activity);
  if (activityKeys.some((k) => !retainedIds.has(k))) {
    const kept: Record<string, typeof activity[string]> = {};
    for (const key of activityKeys) {
      if (retainedIds.has(key)) kept[key] = activity[key];
    }
    activity = kept;
  }

  // GC turnToMessageId — drop entries pointing to evicted messages.
  let turnMap = bot.turnToMessageId;
  const turnEntries = Object.entries(turnMap);
  if (turnEntries.some(([, msgId]) => !retainedIds.has(msgId))) {
    const kept: Record<string, string> = {};
    for (const [turnId, msgId] of turnEntries) {
      if (retainedIds.has(msgId)) kept[turnId] = msgId;
    }
    turnMap = kept;
  }

  // GC partialResponseByUserMsgId — drop entries for evicted messages.
  let partials = bot.partialResponseByUserMsgId;
  const partialKeys = Object.keys(partials);
  if (partialKeys.some((k) => !retainedIds.has(k))) {
    const kept: Record<string, string> = {};
    for (const key of partialKeys) {
      if (retainedIds.has(key)) kept[key] = partials[key];
    }
    partials = kept;
  }

  // GC partialReasoningByUserMsgId (TASK-360/P4) — same as partials above.
  let partialReasonings = bot.partialReasoningByUserMsgId;
  const reasoningKeys = Object.keys(partialReasonings);
  if (reasoningKeys.some((k) => !retainedIds.has(k))) {
    const kept: Record<string, string> = {};
    for (const key of reasoningKeys) {
      if (retainedIds.has(key)) kept[key] = partialReasonings[key];
    }
    partialReasonings = kept;
  }

  // GC partialStartedAtByUserMsgId (TASK-506) — same as partials above.
  let partialStartedAts = bot.partialStartedAtByUserMsgId;
  const startedAtKeys = Object.keys(partialStartedAts);
  if (startedAtKeys.some((k) => !retainedIds.has(k))) {
    const kept: Record<string, number> = {};
    for (const key of startedAtKeys) {
      if (retainedIds.has(key)) kept[key] = partialStartedAts[key];
    }
    partialStartedAts = kept;
  }

  // Derive new oldest timestamp from the first retained message.
  const newOldestTs = trimmed[0]?.timestamp != null
    ? toEpochSeconds(trimmed[0].timestamp)
    : bot.oldestTimestamp;

  return {
    ...bot,
    messages: trimmed,
    activityByMessageId: activity,
    turnToMessageId: turnMap,
    partialResponseByUserMsgId: partials,
    partialReasoningByUserMsgId: partialReasonings,
    partialStartedAtByUserMsgId: partialStartedAts,
    hasMore: true,
    hasMoreOlder: true,
    oldestTimestamp: newOldestTs,
  };
}

// ---- Helpers --------------------------------------------------------------

function ensureBot(bots: Record<string, BotChatState>, botId: string): BotChatState {
  return bots[botId] ?? { ...DEFAULT_BOT_STATE };
}

/** A turn's saved text, plus the live text that streamed past it while it was
 *  being read. Both count from the turn's start, so the tail lines up. */
function withNewerTail(saved: string, live: string | undefined): string {
  return saved && live && live.length > saved.length ? saved + live.slice(saved.length) : saved;
}

function updateBot(
  state: ChatStore,
  botId: string,
  updater: (bot: BotChatState) => BotChatState,
): Partial<ChatStore> {
  const current = ensureBot(state.bots, botId);
  const next = updater(current);
  return next === current ? state : { bots: { ...state.bots, [botId]: next } };
}

/** Swap the first tool call that matches for whatever `next` returns; an empty list removes it. */
function replaceToolCall(
  bot: BotChatState,
  matches: (call: ToolActivityCall) => boolean,
  next: (call: ToolActivityCall) => ToolActivityCall[],
): BotChatState {
  for (const [msgId, calls] of Object.entries(bot.activityByMessageId)) {
    const idx = calls.findIndex(matches);
    if (idx < 0) continue;
    const updated = [...calls.slice(0, idx), ...next(calls[idx]), ...calls.slice(idx + 1)];
    return { ...bot, activityByMessageId: { ...bot.activityByMessageId, [msgId]: updated } };
  }
  return bot;
}

const patchToolCall = (call: ToolActivityCall, update: Partial<ToolActivityCall>): ToolActivityCall =>
  ({ ...call, ...update, resultMeta: mergeToolResultMeta(call.resultMeta, update.resultMeta) });

// ---- Store ----------------------------------------------------------------

// Guard: reuse any existing store if the module is re-evaluated during
// Vite Fast Refresh. Creating a new store on module reload would destroy
// cached per-bot message state. The type is cast loosely here because
// the window property is set by this very module (below); the ?? in
// the export ensures we always get a properly-typed store.
const _existingStore =
  typeof window !== "undefined"
    ? (window as unknown as Record<string, unknown>).__bawthubChatStore
    : undefined;

const _createStore = () => create<ChatStore>((set, get) => ({
  bots: {},

  turnCompletions: {},
  recordTurnCompletion: (event) =>
    set((s) => ({
      turnCompletions: capEntries<TurnCompletionRecord>({
        ...s.turnCompletions,
        [`${event.botId}:${event.turnId}`]: { ...event, receivedAt: Date.now() },
      }, 200),
    })),
  clearTurnCompletion: (botId, turnId) =>
    set((s) => {
      const key = `${botId}:${turnId}`;
      if (!(key in s.turnCompletions)) return s;
      const rest = { ...s.turnCompletions };
      delete rest[key];
      return { turnCompletions: rest };
    }),

  activeTurnsByBot: {},
  liveTurnInfo: {},
  addActiveTurn: (botId, turnId, info) =>
    set((s) => {
      const cur = s.activeTurnsByBot[botId] ?? [];
      const tracked = cur.includes(turnId);
      const prior = (tracked ? s.liveTurnInfo[turnId] : undefined) ?? UNKNOWN_LIVE_TURN;
      const merged = mergeLiveTurnInfo(prior, info);
      if (tracked && merged === prior) return s;
      return {
        ...(tracked ? {} : { activeTurnsByBot: { ...s.activeTurnsByBot, [botId]: [...cur, turnId] } }),
        liveTurnInfo: { ...s.liveTurnInfo, [turnId]: merged },
      };
    }),
  removeActiveTurn: (botId, turnId) =>
    set((s) => {
      const cur = s.activeTurnsByBot[botId];
      if (!cur || cur.length === 0) return s;
      const next = cur.filter((t) => t !== turnId);
      if (next.length === cur.length) return s;
      const rest = { ...s.activeTurnsByBot };
      if (next.length === 0) {
        delete rest[botId];
      } else {
        rest[botId] = next;
      }
      return { activeTurnsByBot: rest, liveTurnInfo: withoutLiveTurns(s.liveTurnInfo, [turnId]) };
    }),
  clearActiveTurns: (botId) =>
    set((s) => {
      if (!s.activeTurnsByBot[botId] && !s.liveChangedFilesByBot[botId]) return s;
      const activeTurnsByBot = { ...s.activeTurnsByBot };
      const liveChangedFilesByBot = { ...s.liveChangedFilesByBot };
      delete activeTurnsByBot[botId];
      delete liveChangedFilesByBot[botId];
      return {
        activeTurnsByBot, liveChangedFilesByBot,
        liveTurnInfo: withoutLiveTurns(s.liveTurnInfo, s.activeTurnsByBot[botId] ?? []),
      };
    }),

  liveChangedFilesByBot: {},
  setLiveChangedFiles: (botId, turnId, summary, updatedAt) =>
    set((s) => ({
      liveChangedFilesByBot: {
        ...s.liveChangedFilesByBot,
        [botId]: {
          ...(s.liveChangedFilesByBot[botId] ?? {}),
          [turnId]: { summary, updatedAt },
        },
      },
    })),
  clearLiveChangedFiles: (botId, turnId) =>
    set((s) => {
      const current = s.liveChangedFilesByBot[botId];
      if (!current) return s;
      const rest = { ...s.liveChangedFilesByBot };
      if (!turnId) {
        delete rest[botId];
        return { liveChangedFilesByBot: rest };
      }
      if (!(turnId in current)) return s;
      const next = { ...current };
      delete next[turnId];
      if (Object.keys(next).length === 0) delete rest[botId];
      else rest[botId] = next;
      return { liveChangedFilesByBot: rest };
    }),

  pendingQuestionsByBot: {},
  setPendingQuestion: (botId, question) =>
    set((s) => {
      if (!question.toolUseId) return s;
      const botBucket = { ...(s.pendingQuestionsByBot[botId] ?? {}) };
      botBucket[question.toolUseId] = question;
      return {
        pendingQuestionsByBot: {
          ...s.pendingQuestionsByBot,
          [botId]: botBucket,
        },
      };
    }),
  clearPendingQuestion: (botId, opts) =>
    set((s) => {
      const cur = s.pendingQuestionsByBot[botId];
      if (!cur) return s;
      // No selector → drop the whole bucket (session reset).
      if (!opts || (!opts.toolUseId && !opts.turnId)) {
        const rest = { ...s.pendingQuestionsByBot };
        delete rest[botId];
        return { pendingQuestionsByBot: rest };
      }
      // Selective clear: drop matching entries only.  Lets the
      // turn_complete handler scope to one turn at a time so a fresh
      // question from a follow-up turn that arrived in the same SSE
      // batch is left intact.
      const next: Record<string, PendingQuestion> = {};
      for (const [tuid, q] of Object.entries(cur)) {
        if (opts.toolUseId && tuid !== opts.toolUseId) {
          next[tuid] = q;
          continue;
        }
        if (opts.turnId && q.turnId !== opts.turnId) {
          next[tuid] = q;
          continue;
        }
        // drop
      }
      if (Object.keys(next).length === Object.keys(cur).length) return s;
      const rest = { ...s.pendingQuestionsByBot };
      if (Object.keys(next).length === 0) {
        delete rest[botId];
      } else {
        rest[botId] = next;
      }
      return { pendingQuestionsByBot: rest };
    }),
  resetPendingQuestions: (botId, questions) =>
    set((s) => {
      const bucket: Record<string, PendingQuestion> = {};
      for (const q of questions) {
        if (q.toolUseId) bucket[q.toolUseId] = q;
      }
      if (Object.keys(bucket).length === 0) {
        if (!s.pendingQuestionsByBot[botId]) return s;
        const rest = { ...s.pendingQuestionsByBot };
        delete rest[botId];
        return { pendingQuestionsByBot: rest };
      }
      return {
        pendingQuestionsByBot: {
          ...s.pendingQuestionsByBot,
          [botId]: bucket,
        },
      };
    }),

  resolvedQuestionsByBot: {},
  setResolvedQuestion: (botId, question) =>
    set((s) => {
      if (!question.toolUseId) return s;
      const botBucket = { ...(s.resolvedQuestionsByBot[botId] ?? {}) };
      botBucket[question.toolUseId] = question;
      return {
        resolvedQuestionsByBot: {
          ...s.resolvedQuestionsByBot,
          [botId]: botBucket,
        },
      };
    }),
  resetResolvedQuestions: (botId, questions) =>
    set((s) => {
      const bucket: Record<string, ResolvedQuestion> = {};
      for (const q of questions) {
        if (q.toolUseId) bucket[q.toolUseId] = q;
      }
      if (Object.keys(bucket).length === 0) {
        if (!s.resolvedQuestionsByBot[botId]) return s;
        const rest = { ...s.resolvedQuestionsByBot };
        delete rest[botId];
        return { resolvedQuestionsByBot: rest };
      }
      return {
        resolvedQuestionsByBot: {
          ...s.resolvedQuestionsByBot,
          [botId]: bucket,
        },
      };
    }),

  pendingApprovalsByBot: {},
  setPendingApproval: (botId, approval) =>
    set((s) => {
      if (!approval.requestId) return s;
      const botBucket = { ...(s.pendingApprovalsByBot[botId] ?? {}) };
      botBucket[approval.requestId] = approval;
      return {
        pendingApprovalsByBot: {
          ...s.pendingApprovalsByBot,
          [botId]: botBucket,
        },
      };
    }),
  clearPendingApproval: (botId, opts) =>
    set((s) => {
      const cur = s.pendingApprovalsByBot[botId];
      if (!cur) return s;
      // No selector → drop the whole bucket (session reset).
      if (!opts || (!opts.requestId && !opts.turnId)) {
        const rest = { ...s.pendingApprovalsByBot };
        delete rest[botId];
        return { pendingApprovalsByBot: rest };
      }
      const next: Record<string, PendingApproval> = {};
      for (const [rid, a] of Object.entries(cur)) {
        if (opts.requestId && rid !== opts.requestId) {
          next[rid] = a;
          continue;
        }
        if (opts.turnId && a.turnId !== opts.turnId) {
          next[rid] = a;
          continue;
        }
        // drop
      }
      if (Object.keys(next).length === Object.keys(cur).length) return s;
      const rest = { ...s.pendingApprovalsByBot };
      if (Object.keys(next).length === 0) {
        delete rest[botId];
      } else {
        rest[botId] = next;
      }
      return { pendingApprovalsByBot: rest };
    }),
  resetPendingApprovals: (botId, approvals) =>
    set((s) => {
      const bucket: Record<string, PendingApproval> = {};
      for (const a of approvals) {
        if (a.requestId) bucket[a.requestId] = a;
      }
      // Preserve recently-received live approvals that the incoming (server)
      // set omits. A hydration fetch can race a just-arrived SSE event whose
      // DB row hasn't committed yet (or was momentarily missing) — wiping the
      // bucket here is what made a live approval card flash then vanish. Stale
      // entries are still dropped: resolved cards are removed via
      // removePendingApproval / approval_resolved, and anything older than the
      // grace window that the server no longer lists is cleared normally.
      const now = Date.now();
      const existing = s.pendingApprovalsByBot[botId];
      if (existing) {
        for (const [id, a] of Object.entries(existing)) {
          if (!bucket[id] && now - (a.receivedAt ?? 0) < APPROVAL_SNAPSHOT_GRACE_MS) {
            bucket[id] = a;
          }
        }
      }
      if (Object.keys(bucket).length === 0) {
        if (!s.pendingApprovalsByBot[botId]) return s;
        const rest = { ...s.pendingApprovalsByBot };
        delete rest[botId];
        return { pendingApprovalsByBot: rest };
      }
      return {
        pendingApprovalsByBot: {
          ...s.pendingApprovalsByBot,
          [botId]: bucket,
        },
      };
    }),

  sseStatus: "connected",
  setSseStatus: (status) => set({ sseStatus: status }),

  getBotState: (botId) => ensureBot(get().bots, botId),

  setMessages: (botId, messages) =>
    set((s) => updateBot(s, botId, (bot) => {
      // local-assistant-* timestamp reconciliation was removed in EPIC
      // TASK-217 / P3: assistant ids are canonical UUIDs (never local-*), and
      // sortMessages already tiebreaks equal timestamps by role (user before
      // assistant), so the post-sort clock-skew fixup is no longer needed.
      const sorted = sortMessages(deduplicateMessages(messages));
      return decayBot({
        ...bot,
        messages: sorted,
        historyLoaded: true,
      }, botId);
    })),

  clearMessages: (botId) =>
    set((s) => updateBot(s, botId, (bot) => ({
      ...bot,
      messages: [],
      activityByMessageId: {},
      subagentsByToolUseId: {},
      historyLoaded: false,
      historyThreadId: null,
      activeStreamMessageId: null,
      lastStreamUserMsgId: null,
      turnToMessageId: {},
      partialResponseByUserMsgId: {},
      partialReasoningByUserMsgId: {},
      partialStartedAtByUserMsgId: {},
      // Reset BOTH pagination directions. A deep-link load
      // (loadHistoryAroundMessage) sets hasMoreNewer=true to enable
      // forward pagination from a non-tail anchor; without resetting
      // here, that flag survives the subsequent live-tail reload and
      // makes the chat behave as if more messages exist beyond what's
      // loaded — which fires phantom loadNewerMessages requests when
      // the user scrolls near the bottom and corrupts the scroll math
      // (totalSize keeps growing under a smooth scroll-to-bottom).
      hasMore: false,
      hasMoreOlder: false,
      hasMoreNewer: false,
      oldestTimestamp: null,
      newestTimestamp: null,
    }))),

  appendMessages: (botId, newMessages) =>
    set((s) => updateBot(s, botId, (bot) => {
      const ids = new Set(bot.messages.map((m) => m.id));
      const deduped = newMessages.filter((m) => m.id && !ids.has(m.id));
      if (deduped.length === 0) return bot;
      return decayBot({ ...bot, messages: sortMessages([...bot.messages, ...deduped]) }, botId);
    })),

  upsertMessage: (botId, message) =>
    set((s) => updateBot(s, botId, (bot) => {
      const idx = bot.messages.findIndex((m) => m.id === message.id);
      if (idx >= 0) {
        const prev = bot.messages[idx];
        const merged = { ...prev, ...message };
        merged.author = mergeStoredMessageAuthor(prev.author, message.author);
        // Canonical-UUID attachment merge (EPIC TASK-217 / P3): a history
        // replay can return the same-id row before its `attachments` JSONB is
        // hydrated. Since the id is now canonical from birth, the optimistic
        // copy and the server copy share this id — so merge attachments onto
        // the existing row instead of letting an attachment-less server copy
        // clobber the just-sent image. Same intent as the old dedup
        // attachment-forwarding, now keyed on the stable id.
        if ((!merged.attachments || merged.attachments.length === 0) && prev.attachments?.length) {
          merged.attachments = prev.attachments;
        }
        if ((!merged.imageDataUrls || merged.imageDataUrls.length === 0) && prev.imageDataUrls?.length) {
          merged.imageDataUrls = prev.imageDataUrls;
        }
        const updated = [...bot.messages];
        updated[idx] = merged;
        return { ...bot, messages: updated };
      }
      return decayBot({ ...bot, messages: sortMessages([...bot.messages, message]) }, botId);
    })),

  refreshAuthorPresentation: (entityType, entityId, author) =>
    set((state) => {
      const normalizedId = entityId.trim().toLowerCase();
      let changed = false;
      const bots = { ...state.bots };
      for (const [botId, bucket] of Object.entries(state.bots)) {
        let bucketChanged = false;
        const messages = bucket.messages.map((message) => {
          if (
            message.author?.entityType !== entityType ||
            message.author.entityId !== normalizedId
          ) return message;
          const nextAuthor = refreshMessageAuthorPresentation(message.author, author);
          if (nextAuthor === message.author) return message;
          bucketChanged = true;
          return { ...message, author: nextAuthor };
        });
        if (bucketChanged) {
          changed = true;
          bots[botId] = { ...bucket, messages };
        }
      }
      return changed ? { ...state, bots } : state;
    }),

  patchAuthorPresentation: (entityType, entityId, patch) =>
    set((state) => {
      const normalizedId = entityId.trim().toLowerCase();
      let changed = false;
      const bots = { ...state.bots };
      for (const [botId, bucket] of Object.entries(state.bots)) {
        let bucketChanged = false;
        const messages = bucket.messages.map((message) => {
          const author = message.author;
          if (author?.entityType !== entityType || author.entityId !== normalizedId) return message;
          const nextAuthor = { ...author, ...patch, presentationResolved: true };
          if (
            nextAuthor.displayName === author.displayName &&
            nextAuthor.color === author.color &&
            nextAuthor.avatar === author.avatar &&
            nextAuthor.avatarRender === author.avatarRender
          ) return message;
          bucketChanged = true;
          return { ...message, author: nextAuthor };
        });
        if (bucketChanged) {
          changed = true;
          bots[botId] = { ...bucket, messages };
        }
      }
      return changed ? { ...state, bots } : state;
    }),

  setActivity: (botId, activity) =>
    set((s) => updateBot(s, botId, (bot) => {
      activity = Object.fromEntries(Object.entries(activity).map(([id, calls]) => [id,
        interruptTerminalToolCalls(calls, (turnId) => !!s.turnCompletions[`${botId}:${turnId}`]) ]));
      const prev = bot.activityByMessageId;
      const keys = Object.keys(activity);
      if (keys.length === Object.keys(prev).length && keys.every((k) => prev[k] === activity[k])) {
        return bot;
      }
      return { ...bot, activityByMessageId: activity };
    })),

  mergeActivity: (botId, activity) =>
    set((s) => updateBot(s, botId, (bot) => {
      const prev = bot.activityByMessageId;
      let changed = false;
      const merged = { ...prev };
      for (const [msgId, calls] of Object.entries(activity)) {
        const before = merged[msgId];
        merged[msgId] = mergeActivityCalls(before || [], interruptTerminalToolCalls(calls, (turnId) => !!s.turnCompletions[`${botId}:${turnId}`]));
        if (merged[msgId].length !== (before?.length ?? 0)) {
          changed = true;
        } else if (before) {
          for (let i = 0; i < merged[msgId].length; i++) {
            if (merged[msgId][i] !== before[i]) { changed = true; break; }
          }
        }
      }
      return changed ? { ...bot, activityByMessageId: merged } : bot;
    })),

  upsertToolCall: (botId, messageId, call) =>
    set((s) => updateBot(s, botId, (bot) => {
      const normalizedCall = {
        ...call,
        name: call.name || "tool",
      };
      // Cross-bucket dedup: if call has a callId, check ALL buckets first.
      // HTTP stream and SSE may store the same tool call under different
      // message ID keys — find and update the existing entry instead of
      // creating a duplicate in a different bucket.
      if (normalizedCall.callId) {
        for (const [existingMsgId, calls] of Object.entries(bot.activityByMessageId)) {
          const idx = calls.findIndex((c) => c.callId === normalizedCall.callId);
          if (idx >= 0) {
            const updated = [...calls];
            updated[idx] = {
              ...updated[idx],
              ...normalizedCall,
              result: normalizedCall.result ?? updated[idx].result,
              status: mergeToolStatus(updated[idx].status, resolveToolStatus(normalizedCall.status, normalizedCall.result)),
              callId: normalizedCall.callId ?? updated[idx].callId,
              durationMs: normalizedCall.durationMs ?? updated[idx].durationMs,
              resultMeta: mergeToolResultMeta(updated[idx].resultMeta, normalizedCall.resultMeta),
            };
            return {
              ...bot,
              activityByMessageId: {
                ...bot.activityByMessageId,
                [existingMsgId]: updated,
              },
            };
          }
        }
      }
      return {
        ...bot,
        activityByMessageId: {
          ...bot.activityByMessageId,
          [messageId]: upsertStreamingToolCall(
            bot.activityByMessageId[messageId] || [],
            normalizedCall,
          ),
        },
      };
    })),

  updateToolCallByCallId: (botId, callId, update) =>
    set((s) => updateBot(s, botId, (bot) => replaceToolCall(bot, (c) => c.callId === callId, (c) => [patchToolCall(c, update)]))),

  removeToolCall: (botId, callId) =>
    set((s) => updateBot(s, botId, (bot) => replaceToolCall(bot, (c) => c.callId === callId, () => []))),

  updateToolCallByToolUseId: (botId, toolUseId, update) =>
    set((s) => updateBot(s, botId, (bot) => replaceToolCall(bot, (c) => c.toolUseId === toolUseId, (c) => [patchToolCall(c, update)]))),

  upsertSubagent: (botId, toolUseId, info) =>
    set((s) => updateBot(s, botId, (bot) => {
      const prev = bot.subagentsByToolUseId[toolUseId] || [];
      const idx = prev.findIndex((sa) => sa.taskId === info.taskId);
      let next: SubagentInfo[];
      if (idx >= 0) {
        next = [...prev];
        next[idx] = mergeSubagent(next[idx], info);
      } else {
        next = [...prev, mergeSubagent(undefined, info)];
      }
      return {
        ...bot,
        subagentsByToolUseId: { ...bot.subagentsByToolUseId, [toolUseId]: next },
      };
    })),

  reKeyOrphanedActivity: (botId, knownMessageIds, targetMessageId) =>
    set((s) => updateBot(s, botId, (bot) => {
      const mapping: Record<string, string> = {};
      for (const [key, calls] of Object.entries(bot.activityByMessageId)) {
        // Unloaded canonical message IDs are not orphans, and a raw turn ID
        // only belongs here when its own authoritative turn mapping says so.
        if (!knownMessageIds.has(key) && isUnresolvedTurnBucket(key, calls) &&
            bot.turnToMessageId[key] === targetMessageId) mapping[key] = targetMessageId;
      }
      if (Object.keys(mapping).length === 0) return bot;
      const result: Record<string, ToolActivityCall[]> = {};
      for (const [key, calls] of Object.entries(bot.activityByMessageId)) {
        const target = mapping[key] ?? key;
        result[target] = mergeActivityCalls(result[target] || [], calls);
      }
      return { ...bot, activityByMessageId: result };
    })),

  reKeyActivityByMapping: (botId, mapping) =>
    set((s) => updateBot(s, botId, (bot) => {
      const result: Record<string, ToolActivityCall[]> = {};
      let changed = false;
      for (const [key, calls] of Object.entries(bot.activityByMessageId)) {
        const newKey = mapping[key] ?? key;
        if (newKey !== key) changed = true;
        result[newKey] = mergeActivityCalls(result[newKey] || [], calls);
      }
      if (!changed) return bot;
      return { ...bot, activityByMessageId: result };
    })),

  setPagination: (botId, hasMore, oldestTimestamp) =>
    set((s) => updateBot(s, botId, (bot) => ({
      ...bot,
      hasMore,
      hasMoreOlder: hasMore,
      oldestTimestamp,
    }))),

  setNewerPagination: (botId, hasMoreNewer, newestTimestamp) =>
    set((s) => updateBot(s, botId, (bot) => ({
      ...bot,
      hasMoreNewer,
      newestTimestamp,
    }))),

  setHistoryUsesUserFilter: (botId, value) =>
    set((s) => updateBot(s, botId, (bot) => ({
      ...bot,
      historyUsesUserFilter: value,
    }))),

  setHistoryLoaded: (botId, value) =>
    set((s) => updateBot(s, botId, (bot) => ({
      ...bot,
      historyLoaded: value,
    }))),

  setHistoryThread: (botId, threadId) =>
    set((s) => updateBot(s, botId, (bot) => (bot.historyThreadId === threadId ? bot : { ...bot, historyThreadId: threadId }))),

  setActiveStreamMessageId: (botId, id) =>
    set((s) => updateBot(s, botId, (bot) => ({
      ...bot,
      activeStreamMessageId: id,
    }))),

  setLastStreamUserMsgId: (botId, id) =>
    set((s) => updateBot(s, botId, (bot) => ({
      ...bot,
      lastStreamUserMsgId: id,
    }))),

  removeMessage: (botId, messageId) =>
    set((s) => updateBot(s, botId, (bot) => ({
      ...bot,
      messages: bot.messages.filter((m) => m.id !== messageId),
    }))),

  dropRemovedMessages: (botId, messageIds, turnId) =>
    set((s) => {
      if (!s.bots[botId]) return s;
      return updateBot(s, botId, (bot) => {
        const gone = new Set(messageIds);
        const messages = bot.messages.filter((m) => !m.id || !gone.has(m.id));
        let activityChanged = false;
        const activityByMessageId: Record<string, ToolActivityCall[]> = {};
        for (const [key, calls] of Object.entries(bot.activityByMessageId)) {
          const kept = gone.has(key) || key === turnId ? null : turnId ? calls.filter((c) => c.turnId !== turnId) : calls;
          if (kept?.length === calls.length) activityByMessageId[key] = calls;
          else {
            activityChanged = true;
            if (kept?.length) activityByMessageId[key] = kept;
          }
        }
        if (messages.length === bot.messages.length && !activityChanged) return bot;
        return { ...bot, messages, ...(activityChanged ? { activityByMessageId } : {}) };
      });
    }),

  setTurnMessageMapping: (botId, turnId, messageId) =>
    set((s) => updateBot(s, botId, (bot) => ({
      ...bot,
      turnToMessageId: { ...bot.turnToMessageId, [turnId]: messageId },
    }))),

  clearTurnMessageMapping: (botId, turnId) =>
    set((s) => updateBot(s, botId, (bot) => {
      if (!(turnId in bot.turnToMessageId)) return bot;
      const rest = { ...bot.turnToMessageId };
      delete rest[turnId];
      return { ...bot, turnToMessageId: rest };
    })),

  resetTurnMessageMappings: (botId, mapping) =>
    set((s) => updateBot(s, botId, (bot) => ({
      ...bot,
      turnToMessageId: mapping,
    }))),

  resolvePendingActivity: (botId) =>
    set((s) => updateBot(s, botId, (bot) => {
      const prev = bot.activityByMessageId;
      let changed = false;
      const resolved: Record<string, ToolActivityCall[]> = {};
      for (const [msgId, calls] of Object.entries(prev)) {
        const updated = calls.map((c) => {
          if (c.status === "pending") {
            changed = true;
            return { ...c, status: "interrupted" as const };
          }
          return c;
        });
        resolved[msgId] = updated;
      }
      if (!changed) return bot;
      return { ...bot, activityByMessageId: resolved };
    })),

  setPartialResponse: (botId, userMessageId, content) =>
    set((s) => updateBot(s, botId, (bot) => {
      const existing = bot.partialResponseByUserMsgId[userMessageId];
      const next = withNewerTail(content, existing);
      if (existing === next) return bot;
      return {
        ...bot,
        partialResponseByUserMsgId: {
          ...bot.partialResponseByUserMsgId,
          [userMessageId]: next,
        },
      };
    })),

  // TASK-360 (P4): stash resumed partial reasoning for a user message.
  setPartialReasoning: (botId, userMessageId, reasoning) =>
    set((s) => updateBot(s, botId, (bot) => {
      const existing = bot.partialReasoningByUserMsgId[userMessageId];
      const next = withNewerTail(reasoning, existing);
      if (existing === next) return bot;
      return {
        ...bot,
        partialReasoningByUserMsgId: {
          ...bot.partialReasoningByUserMsgId,
          [userMessageId]: next,
        },
      };
    })),

  // TASK-506: stash a resumed turn's start time so the elapsed pill can tick.
  setPartialStartedAt: (botId, userMessageId, startedAt) =>
    set((s) => updateBot(s, botId, (bot) => {
      if (bot.partialStartedAtByUserMsgId[userMessageId] === startedAt) return bot;
      return {
        ...bot,
        partialStartedAtByUserMsgId: {
          ...bot.partialStartedAtByUserMsgId,
          [userMessageId]: startedAt,
        },
      };
    })),

  // TASK-506: live reasoning-lane splice. Mirrors mergePartialResponse's
  // absolute-offset positioning so a tab that seeded the reasoning prefix from
  // turn_logs.reasoning (resumeScan) then keeps receiving reasoning_delta events
  // lands each delta at its true position — no gap, no double-count against the
  // seed, regardless of connect-vs-snapshot ordering. When `offset` is
  // null/undefined (backend predating the reasoning_offset stamp) it APPENDS,
  // which stays correct because the unified stream is forward-only per consumer
  // (fresh window-scoped consumer_id → reads only new events, no replay).
  mergePartialReasoning: (botId, userMessageId, offset, delta) =>
    set((s) => updateBot(s, botId, (bot) => {
      if (!delta) return bot;
      const existing = bot.partialReasoningByUserMsgId[userMessageId] || "";
      let next: string;
      if (offset == null || !Number.isFinite(offset)) {
        // No offset: append. Idempotent-ish — forward-only stream means we won't
        // re-see prior deltas; a stale seed can drift a few chars but the
        // turn_complete history refetch backfills the authoritative reasoning.
        next = existing + delta;
      } else {
        const safeOffset = Math.max(0, offset);
        const base =
          safeOffset > existing.length
            ? existing + " ".repeat(safeOffset - existing.length)
            : existing;
        const end = safeOffset + delta.length;
        next =
          base.slice(0, safeOffset) + delta + (base.length > end ? base.slice(end) : "");
      }
      // Never lose already-known reasoning (idempotent replays, seed-vs-live races).
      if (next.length < existing.length) next = existing;
      if (next === existing) return bot;
      return {
        ...bot,
        partialReasoningByUserMsgId: {
          ...bot.partialReasoningByUserMsgId,
          [userMessageId]: next,
        },
      };
    })),

  mergePartialResponse: (botId, userMessageId, offset, delta) =>
    set((s) => updateBot(s, botId, (bot) => {
      const existing = bot.partialResponseByUserMsgId[userMessageId] || "";
      // `offset` is an ABSOLUTE char position from the server's `_text_chars`
      // counter — the SAME budget that stamps every tool's textOffset. So the
      // one correct home for this delta is [offset, offset+len). Writing it
      // anywhere else desyncs buffer length from the server char count, and then
      // every later tool cut drifts and slices bubbles mid-word — the recurring
      // "split" bug, worst on a SECOND client that joined mid-turn and missed the
      // prefix deltas (the old code APPENDED in that case, cementing the drift).
      const safeOffset = Math.max(0, offset);
      // Missing prefix (mid-turn join / dropped delta): pad the gap so this delta
      // still lands at its true absolute position. The pad is overwritten when
      // the missing delta replays; alignment holds regardless.
      const base =
        safeOffset > existing.length
          ? existing + " ".repeat(safeOffset - existing.length)
          : existing;
      // Overwrite in place, but preserve any already-known tail beyond this delta
      // (out-of-order / replayed deltas) instead of truncating it.
      const end = safeOffset + delta.length;
      let next =
        base.slice(0, safeOffset) + delta + (base.length > end ? base.slice(end) : "");
      // Never lose already-known text (idempotent replays, seed-vs-live races).
      if (next.length < existing.length) next = existing;
      if (next === existing) return bot;
      return {
        ...bot,
        partialResponseByUserMsgId: {
          ...bot.partialResponseByUserMsgId,
          [userMessageId]: next,
        },
      };
    })),

  clearPartialResponse: (botId, userMessageId) =>
    set((s) => updateBot(s, botId, (bot) => {
      const hasResp = userMessageId in bot.partialResponseByUserMsgId;
      const hasReason = userMessageId in bot.partialReasoningByUserMsgId;
      const hasStarted = userMessageId in bot.partialStartedAtByUserMsgId;
      if (!hasResp && !hasReason && !hasStarted) return bot;
      const rest = { ...bot.partialResponseByUserMsgId };
      delete rest[userMessageId];
      // TASK-360 (P4): clear the reasoning partial in lockstep.
      const restReason = { ...bot.partialReasoningByUserMsgId };
      delete restReason[userMessageId];
      // TASK-506: clear the resumed-turn start time in lockstep.
      const restStarted = { ...bot.partialStartedAtByUserMsgId };
      delete restStarted[userMessageId];
      return {
        ...bot,
        partialResponseByUserMsgId: rest,
        partialReasoningByUserMsgId: restReason,
        partialStartedAtByUserMsgId: restStarted,
      };
    })),

  clearAllPartialResponses: (botId) =>
    set((s) => updateBot(s, botId, (bot) => {
      if (
        Object.keys(bot.partialResponseByUserMsgId).length === 0 &&
        Object.keys(bot.partialReasoningByUserMsgId).length === 0 &&
        Object.keys(bot.partialStartedAtByUserMsgId).length === 0
      ) return bot;
      return {
        ...bot,
        partialResponseByUserMsgId: {},
        partialReasoningByUserMsgId: {},
        partialStartedAtByUserMsgId: {},
      };
    })),
}));

export const useChatStore =
  (_existingStore as ReturnType<typeof _createStore> | undefined) ?? _createStore();
installLiveChangedFilesSlice(useChatStore);

// Expose store on window so Playwright/devtools can inspect state during
// diagnostic sessions, AND so the guard above can recover it if the module
// is re-evaluated during Vite Fast Refresh.
if (typeof window !== "undefined") {
  (window as unknown as { __bawthubChatStore?: typeof useChatStore }).__bawthubChatStore = useChatStore;
}
