import type { MessageAuthor } from "./messageAuthor";
import type { ScheduledMessageOrigin } from "./history/schedulerOrigin";
import type { ApproverNotice } from "./history/approverNotice";
import type { ReasoningSegment } from "./interleave";
import type { ChangedFilesSummary } from "./changedFiles/types";
import type { UsageBalance, UsageLimit } from "./useUsage";
import type { GateRefusal } from "@/lib/systemGate";

/** A user message a system freeze or hold refused (TASK-2853). */
export interface RefusedMessage {
  botId: string;
  refusal: GateRefusal;
  /** The bubble carries the whole notice (a steer); otherwise a notice row
   * below it says why and the bubble shows only who, until when and the action. */
  standalone: boolean;
  /** The message box it was sent from; absent is the bot's ordinary chat. */
  box?: string;
}

/** Account quota reading cached when the turn ended (TASK-1501). `fetched_at`
 *  (epoch seconds) can predate the turn by up to the usage cache TTL. */
export interface QuotaSnapshot {
  provider: string;
  display_name?: string;
  kind?: string;
  fetched_at: number;
  limits: UsageLimit[];
  balance?: UsageBalance | null;
}

/** One compaction inside a turn. Times are epoch seconds; `text_offset` counts
 *  the reply characters written before it, like a tool call's offset. */
export interface TurnCompaction {
  started_at: number;
  ended_at: number | null;
  outcome: "success" | "failed" | null;
  text_offset: number;
}

export interface TokenUsage {
  input_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  output_tokens: number;
  /** Reasoning/thinking share of output_tokens for the whole turn (counted, never derived from reasoning text). */
  reasoning_tokens?: number | null;
  /** "exact" when the provider reports it (OpenAI/Codex), "estimated" otherwise (Claude). */
  reasoning_source?: string | null;
  /** Provider-normalized resident prompt tokens for the current model iteration. */
  resident_tokens?: number;
  /** Provenance: measured provider iteration, estimated reset seed, etc. */
  resident_source?: string;
  /** Whether this snapshot is live/partial, terminal/final, estimated, or reset. */
  usage_status?: string;
  /** Compact native CLI /context facts (validated at render time); absent on older turns. */
  context_breakdown?: unknown;
  /** Why a completed turn has no breakdown: "unavailable" = the post-turn /context read timed out or failed. */
  context_breakdown_status?: string;
  /** "compact" on a compaction turn, whose post-compact context has not been read yet. */
  context_action?: string;
  /** Result of that compaction, persisted in the turn log. */
  context_action_outcome?: "success" | "failed";
  /** "auto_new" turns: how full the previous turn left the context, in % of the compact size. */
  context_action_percent?: number;
  /** Why an "auto_new" turn started over. "model_window": same chat, but too long for the model now in use. */
  context_action_reason?: string;
  /** Claude Code auto-compact trigger in tokens (native /context), when reported. */
  auto_compact_threshold?: number | null;
  /** Model's max context window (from upstream SDK modelUsage). */
  context_window?: number | null;
  /** Model's max output tokens, when known. */
  max_output_tokens?: number | null;
  /** Turn dollars; billing meaning and provenance are separate from the number. */
  total_cost_usd?: number | null;
  cost_kind?: "billed" | "notional" | "none" | "unknown";
  cost_source?: string | null;
  /** Access path that served the turn, frozen into the turn log at write time.
   *  Absent on live snapshots and pre-snapshot rows. */
  access_path?: TurnAccessPath | null;
  /** Sums across every upstream request in the turn (the rows above describe only the final one). */
  turn_request_totals?: TurnRequestTotals | null;
  /** Every compaction during the turn (validated at render time by parseCompactions). */
  compactions?: TurnCompaction[];
  /** Per-turn SDK options and foreground cache evidence, not current provider state. */
  prompt_cache?: unknown;
  /** Set when the turn ran out of quota and moved to the bot's fallback account. */
  route_switch?: TurnRouteSwitch | null;
}

/** The two accounts of a turn that switched (TASK-4798). The turn's own access path, cost and output
 *  are the account it finished on; `turn_request_totals` is both. */
export interface TurnRouteSwitch {
  at_ms: number;
  from: {
    /** `model@access_path`. */
    ref?: string | null;
    access_path?: TurnAccessPath | null;
    /** The refused turn, when the fallback answered in a new one; its usage is on that turn. */
    turn_id?: string;
    turn_request_totals?: Pick<TurnRequestTotals, "requests"> | null;
    total_cost_usd?: number | null;
    cost_kind?: TokenUsage["cost_kind"];
    cost_source?: string | null;
  };
  to: { ref?: string | null; access_path?: TurnAccessPath | null };
}

/** Turn-wide upstream request totals; input_tokens includes cached and cache-write tokens. */
export interface TurnRequestTotals {
  requests: number;
  input_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  requests_with_cache_read?: number;
}

/** Catalog facts of the route that served a turn (labels are derived, never stored). */
export interface TurnAccessPath {
  key: string;
  vendor: string;
  protocol: string;
  auth_mechanism?: string | null;
  engine_kind?: string | null;
  /** Frozen provider billing capability; absent on older snapshots. */
  billing_mode?: "subscription" | "metered" | "unknown";
}

/**
 * Persisted media attachment shape — comes from chat_history.attachments
 * via `/v1/history`.  The backend stores ULIDs and a urls map; we
 * normalize snake_case → camelCase and rewrite the `/v1/uploads/...`
 * paths to the bawthub `/api/chat/uploads/...` proxy at history-load
 * time, so consumers only ever see same-origin URLs.
 */
export interface MessageAttachment {
  assetId: string;
  /** TASK-847: "image" renders as a thumbnail → lightbox; "file" renders as a
   *  download chip. Backend rows without a kind are images (legacy). */
  kind: "image" | "file";
  mimeType: string;
  width?: number;
  height?: number;
  /** Caller-supplied display name (files always have one; images may not). */
  filename?: string;
  sizeBytes?: number;
  /** Images: thumb/preview/original (the size models read), and full, the
   *  picture as it was sent (TASK-5127). Files: original (+ download, which forces
   *  Content-Disposition: attachment). Missing keys fall back to `original`. */
  urls: { thumb?: string; preview?: string; original: string; full?: string; download?: string };
  /** TASK-3360: sent inline to a private bot and never stored; no URLs to open. */
  inline?: boolean;
  /** TASK-3611: one-line description written in the background after upload. */
  caption?: string;
}

/** Images only — the lightbox and thumbnail grids never receive file chips. */
export function imageAttachments(attachments: MessageAttachment[] | undefined | null): MessageAttachment[] {
  return (attachments ?? []).filter((a) => a.kind === "image");
}

export interface Message {
  id?: string;
  role: "user" | "assistant" | "system";
  content: string;
  /** Canonical conversational author. Protocol role still controls provider and
   * renderer behavior; this envelope controls visible identity and alignment. */
  author?: MessageAuthor;
  /** Server-joined origin only. null explicitly clears stale origin on refresh. */
  scheduler?: ScheduledMessageOrigin | null;
  /** Server-joined approver notice (TASK-1661). null explicitly clears it on refresh. */
  approvalNotice?: ApproverNotice | null;
  /** Committed acceptance receipt on this exact user prompt, not selected-view state. */
  sessionResumption?: import("./threads/sessionResumption").SessionResumption | null;
  /** Server-stored conversation (session) of this row (TASK-2749). Absent until
   *  the server says; never inferred from the current thread pointer. */
  sessionId?: string;
  /** TASK-3888: "side" on a side chat's rows, live and after it ends. */
  lane?: "side";
  timestamp?: string | number;
  /** Epoch seconds the user said or sent it (TASK-4807), the time shown. One that
   *  waited is placed by `timestamp`, when its turn started. */
  sentAt?: number;
  /** Original server time for paging; display normalization can shift tied timestamps. */
  historyTimestamp?: number;
  /** Canonical originating user-message UUID for assistant rows. */
  replyToMessageId?: string;
  /** Client-only send-time notice (TASK-1982). It answers no prompt, so it never
   * ends the adjacent turn's in-flight bubble or hides that turn's steers. */
  localNotice?: boolean;
  /** Client-only (TASK-2853): a freeze or hold refused this user message. Its
   * bubble shows the refusal in place, with Send anyway under a freeze. */
  gateRefusal?: RefusedMessage;
  /** Real wall-clock completion time for assistant display. `timestamp` may be a
   * synthetic ordering key (user time + 1ms) while a concurrent turn streams. */
  completedAt?: string | number;
  /** Mid-turn steering: the triggering user-message id of the still-active
   * assistant turn this user bubble interrupted. The timeline projection removes
   * this message's duplicate top-level row and renders it inside that turn. */
  interruptSourceMessageId?: string;
  /** Assistant-content character count visible when this interrupt was submitted.
   * Uses the same coordinate space as tool-call textOffset values.
   * On a line Narrator said: how much of the reply it tells was written then
   * (TASK-4865); Infinity while it is being said, for all there is so far. */
  interruptContentOffset?: number;
  /** Live-only: the turn a steer message was delivered into. Orders that turn's
   * committed reply after it, as history does (TASK-2146). */
  steerTurnId?: string;
  /** On a line Narrator said (`lv-` id): the prompt whose reply it tells (TASK-4742). */
  tellsMessageId?: string;
  /** Client-only (TASK-4004): a bot's or the system's queued message, drawn from
   * its delivery. Nothing is saved until the bot gets it. */
  unsent?: boolean;
  /** Client-only (TASK-4901): the waiting message this one shows as part of. */
  joinedTo?: string;
  /** Client-only, on a row drawn with others in it (`composeJoined`): their ids. */
  joinedIds?: string[];
  /** Saved Speak-responses audio for assistant rows (TASK-1115). */
  responseAudio?: import("./responseAudio/responseAudioStore").ResponseAudioInfo | null;
  animate?: boolean;
  /**
   * Base64 data URLs of attached images.  Optimistic-render-only — used
   * for the instant local thumbnail on the just-sent user bubble before
   * the history reload replaces this entry with the server version (which
   * carries `attachments[]` instead).  Not persisted to history.
   *
   * Deprecated render path kept for one release per TASK-228/229; bubble
   * code prefers `attachments[]` when both are present.
   */
  imageDataUrls?: string[];
  /** This tab is still uploading the message's attachments (TASK-3749). */
  uploading?: boolean;
  /**
   * Server-known image attachments (TASK-229).  Populated by
   * `normalizeHistoryPayload` from the chat_history row.  Bubble code
   * renders these in preference to `imageDataUrls` so the thumbnail
   * URL is stable across reloads.
   */
  attachments?: MessageAttachment[];
  /** Upstream SDK token usage for this assistant turn (claude_code, etc.).
   *  Surfaced in the bubble's lower-right pill — input/cache/output and
   *  % of model context window used. Populated either from the turn_complete
   *  SSE event live, or from the persisted turn-log on history load. */
  tokenUsage?: TokenUsage;
  /** Stored account quota for this turn; older turns render it instead of live quota. */
  quotaSnapshot?: QuotaSnapshot;
  /** Catalog alias of the model that produced this assistant turn (matches the
   *  turn-log `model` and the /v1/models pricing key). Populated from the
   *  turn_complete SSE event live or the turn-log backfill on history load;
   *  lets the context badge cost this specific turn at the right rates. */
  model?: string | null;
  /** Model reasoning ("thinking") for this assistant turn (TASK-301).
   * Rendered separately from `content`; streamed live and hydrated from the
   * display-only history column without entering the model transcript. */
  reasoning?: string;
  /** Session-local offset-stamped runs for exact live interleaving. */
  reasoningSegments?: ReasoningSegment[];
  /** TASK-661: files this assistant turn changed (paths + kind + ± counts).
   *  Populated live from the turn_complete SSE event and durably from the
   *  turn-log backfill on history load — identical shape both ways. The
   *  changed-files dock shows them. */
  changedFiles?: ChangedFilesSummary;
  /** The user stopped this assistant turn (turn status/end_reason "aborted").
   *  Grafted live from turn_complete and on reload from the turn log, never
   *  inferred from content, so the Stopped marker matches in both views. */
  stopped?: boolean;
  /** The server found this finished reply claims work but no tool call was
   *  recorded. Carried like `stopped`; never worked out from the tool cards. */
  noToolsRecorded?: boolean;
}

