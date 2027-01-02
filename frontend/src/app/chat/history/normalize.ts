/**
 * History payload normalization — pure functions that coerce backend
 * `/api/chat/history` responses into the frontend Message shape.
 *
 * Extracted verbatim from ChatUI.tsx (TASK-193 phase 1). Behavior is
 * locked by ./normalize.test.ts — change tests first if you must change
 * behavior here.
 */
import { noteDreams } from "../dreams/dreams";
import { noteHeardHistory } from "../heard/heardReply";
import { parseResponseAudio } from "../responseAudio/responseAudioStore";
import type { Message, MessageAttachment, TokenUsage } from "../useChatStore";
import type { QuotaSnapshot } from "../messageTypes";
import { normalizeMessageAuthor } from "../messageAuthor";
import { normalizeSchedulerOrigin } from "./schedulerOrigin";
import { normalizeApproverNotice } from "./approverNotice";
import { normalizeSessionResumption } from "../threads/sessionResumption";
import { proxifyUploadUrl } from "../../../lib/uploadUrls";
import { parseUsageWithoutIteration } from "../usage/turnUsageEvent";
import { toEpochSeconds } from "@/lib/dates";

export type HistoryPayloadRecord = {
  response_audio?: unknown;
  /** A spoken reply cut to what the user heard (TASK-3893): its whole text in pieces. */
  heard_segments?: unknown;
  id?: unknown;
  role?: unknown;
  content?: unknown;
  timestamp?: unknown;
  /** TASK-229: chat_history.attachments JSONB (snake_case from backend). */
  attachments?: unknown;
  /** TASK-301: persisted model reasoning ("thinking") for assistant rows. */
  reasoning?: unknown;
  /** Canonical conversational identity, hydrated by llm-bawt. */
  author?: unknown;
  scheduler?: unknown;
  approval_notice?: unknown;
  /** Committed pointer transition, joined by the exact canonical user UUID. */
  session_resumption?: unknown;
  /** Session the row is stored in (TASK-2749); null when unknown. */
  session_id?: unknown;
  /** Canonical triggering user-message UUID for assistant rows. */
  reply_to_message_id?: unknown;
  /** "side" for a side-chat row (TASK-3888). */
  lane?: unknown;
  /** Turn stats for assistant rows, joined from turn_logs by assistant UUID. */
  model?: unknown;
  token_usage?: unknown;
  /** Account quota cached when the turn ended (TASK-1501); null when none. */
  quota_snapshot?: unknown;
  /** Epoch seconds the turn finished. */
  completed_at?: unknown;
  /** True when the reply claims work but its turn recorded no tool call. */
  no_tools_recorded?: unknown;
  /** Epoch seconds the user sent it, for a row a delivery carried. */
  sent_at?: unknown;
  /** Persisted mid-turn interrupt anchor for user rows. */
  interrupt_source_message_id?: unknown;
  tells_message_id?: unknown;
  interrupt_content_offset?: unknown;
};

// Upload URL rewriting lives in the dependency-free `@/lib/uploadUrls`;
// re-exported here for existing callers/tests.
export { proxifyUploadUrl };

/**
 * Normalize one chat_history attachment row from backend (snake_case +
 * `/v1/uploads/...` URLs) to the frontend MessageAttachment shape
 * (camelCase + `/api/chat/uploads/...` URLs).  Drops the row entirely
 * if any required field is missing or malformed — we never want a
 * half-formed entry rendering a broken <img>.
 */
export function normalizeHistoryAttachment(raw: unknown): MessageAttachment | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as {
    asset_id?: unknown;
    kind?: unknown;
    mime_type?: unknown;
    width?: unknown;
    height?: unknown;
    filename?: unknown;
    size_bytes?: unknown;
    urls?: unknown;
    caption?: unknown;
  };
  if ((r as { inline?: unknown }).inline === true && typeof r.mime_type === "string") {
    // TASK-3360: a private bot's attachment went into that turn's context only.
    const name = typeof r.filename === "string" && r.filename.length > 0 ? r.filename : undefined;
    return {
      assetId: `inline:${name ?? r.mime_type}`,
      kind: "file",
      mimeType: r.mime_type,
      ...(name ? { filename: name } : {}),
      ...(typeof r.size_bytes === "number" ? { sizeBytes: r.size_bytes } : {}),
      urls: { original: "" },
      inline: true,
    };
  }
  if (typeof r.asset_id !== "string" || r.asset_id.length === 0) return null;
  // TASK-847: "file" attachments carry only `original` (+ `download`); images
  // keep the thumb/preview/original trio. Anything else is unknown → drop.
  const kind: "image" | "file" | null =
    r.kind === "image" || r.kind === undefined || r.kind === null ? "image"
    : r.kind === "file" ? "file"
    : null;
  if (kind === null) return null;
  if (typeof r.mime_type !== "string") return null;
  if (!r.urls || typeof r.urls !== "object") return null;
  const u = r.urls as { thumb?: unknown; preview?: unknown; original?: unknown; full?: unknown; download?: unknown };
  if (typeof u.original !== "string") return null;
  if (kind === "image" && (typeof u.thumb !== "string" || typeof u.preview !== "string")) return null;
  const original = proxifyUploadUrl(u.original);
  return {
    assetId: r.asset_id,
    kind,
    mimeType: r.mime_type,
    width: typeof r.width === "number" ? r.width : undefined,
    height: typeof r.height === "number" ? r.height : undefined,
    ...(typeof r.filename === "string" && r.filename.length > 0 ? { filename: r.filename } : {}),
    ...(typeof r.size_bytes === "number" ? { sizeBytes: r.size_bytes } : {}),
    ...(typeof r.caption === "string" && r.caption.trim() ? { caption: r.caption.trim() } : {}),
    urls: {
      original,
      ...(typeof u.thumb === "string" ? { thumb: proxifyUploadUrl(u.thumb) } : {}),
      ...(typeof u.preview === "string" ? { preview: proxifyUploadUrl(u.preview) } : {}),
      ...(typeof u.full === "string" ? { full: proxifyUploadUrl(u.full) } : {}),
      ...(typeof u.download === "string" ? { download: proxifyUploadUrl(u.download) } : {}),
    },
  };
}

/** Normalize a raw attachment list (history row, tool_end event, or
 *  `/v1/tool-calls` call) — malformed entries drop out. Non-arrays → []. */
export function normalizeHistoryAttachments(raw: unknown): MessageAttachment[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(normalizeHistoryAttachment)
    .filter((a): a is MessageAttachment => a !== null);
}

function isTokenUsage(value: unknown): value is TokenUsage {
  if (!value || typeof value !== "object") return false;
  const usage = value as Record<string, unknown>;
  return ["input_tokens", "cache_read_tokens", "cache_creation_tokens", "output_tokens"].every(
    (key) => typeof usage[key] === "number",
  );
}

/** Keep persisted measurements intact; cancelled/errored turns can carry metadata alone. */
export function normalizePersistedUsage(value: unknown): TokenUsage | null {
  return isTokenUsage(value) ? value : parseUsageWithoutIteration(value);
}

function isQuotaSnapshot(value: unknown): value is QuotaSnapshot {
  if (!value || typeof value !== "object") return false;
  const snap = value as Partial<QuotaSnapshot>;
  return typeof snap.provider === "string" && typeof snap.fetched_at === "number"
    && Number.isFinite(snap.fetched_at) && Array.isArray(snap.limits);
}

/** Model, usage and completion time carried by a history row — the persisted
 *  turn stats, so a reload renders exactly what the live turn showed. */
export function normalizeHistoryTurnStats(
  record: Pick<HistoryPayloadRecord, "model" | "token_usage" | "completed_at" | "quota_snapshot" | "no_tools_recorded">,
): Pick<Message, "model" | "tokenUsage" | "completedAt" | "quotaSnapshot" | "noToolsRecorded"> {
  const usage = normalizePersistedUsage(record.token_usage);
  return {
    ...(isQuotaSnapshot(record.quota_snapshot) ? { quotaSnapshot: record.quota_snapshot } : {}),
    ...(typeof record.model === "string" && record.model ? { model: record.model } : {}),
    ...(usage ? { tokenUsage: usage } : {}),
    ...(typeof record.completed_at === "number" && Number.isFinite(record.completed_at)
      ? { completedAt: record.completed_at }
      : {}),
    ...(record.no_tools_recorded === true ? { noToolsRecorded: true } : {}),
  };
}

export function hashString(input: string): string {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) | 0;
  }
  return Math.abs(hash).toString(36);
}

export function normalizeHistoryPayload(payload: unknown, direction: "older" | "newer" = "older"): {
  messages: Message[];
  hasMore: boolean;
  oldestTimestamp: number | null;
} {
  const normalizeRecords = (records: HistoryPayloadRecord[]): Message[] => {
    noteHeardHistory(records);
    return normalizeHistoryMessages(
      records.map((record) => {
        const attachments = normalizeHistoryAttachments(record.attachments);
        return {
          id: typeof record.id === "string" ? record.id : undefined,
          role: record.role === "user" || record.role === "assistant" || record.role === "system"
            ? record.role
            : "assistant",
          content: typeof record.content === "string" ? record.content : "",
          author: normalizeMessageAuthor(record.author),
          ...(Object.hasOwn(record, "scheduler") ? {
            scheduler: record.role === "user" ? normalizeSchedulerOrigin(record.scheduler) : null,
          } : {}),
          ...(Object.hasOwn(record, "approval_notice") ? {
            approvalNotice: record.role === "user" ? normalizeApproverNotice(record.approval_notice) : null,
          } : {}),
          ...(Object.hasOwn(record, "session_resumption") ? {
            sessionResumption: record.role === "user" && typeof record.id === "string" && record.id
              ? normalizeSessionResumption(record.session_resumption) : null,
          } : {}),
          ...(typeof record.reply_to_message_id === "string" && record.reply_to_message_id
            ? { replyToMessageId: record.reply_to_message_id }
            : {}),
          ...(typeof record.tells_message_id === "string" && record.tells_message_id
            ? { tellsMessageId: record.tells_message_id }
            : {}),
          ...(typeof record.session_id === "string" && record.session_id
            ? { sessionId: record.session_id }
            : {}),
          ...(record.lane === "side" ? { lane: "side" as const } : {}),
          ...(typeof record.sent_at === "number" ? { sentAt: record.sent_at } : {}),
          ...normalizeHistoryTurnStats(record),
          ...(record.role === "assistant" && record.response_audio
            ? { responseAudio: parseResponseAudio(record.response_audio) }
            : {}),
          ...(record.role === "user" && typeof record.interrupt_source_message_id === "string" &&
            record.interrupt_source_message_id
            ? { interruptSourceMessageId: record.interrupt_source_message_id }
            : {}),
          // On a reply it is Narrator's line: how much was written when it was said (TASK-4865).
          ...(typeof record.interrupt_content_offset === "number" && Number.isFinite(record.interrupt_content_offset)
            ? { interruptContentOffset: Math.max(0, record.interrupt_content_offset) }
            : {}),
          timestamp:
            typeof record.timestamp === "string" || typeof record.timestamp === "number"
              ? String(record.timestamp)
              : undefined,
          historyTimestamp:
            typeof record.timestamp === "string" || typeof record.timestamp === "number"
              ? toEpochSeconds(record.timestamp) ?? undefined
              : undefined,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(typeof record.reasoning === "string" && record.reasoning.length > 0
            ? { reasoning: record.reasoning }
            : {}),
        };
      })
    );
  };

  if (Array.isArray(payload)) {
    return {
      messages: normalizeRecords(payload as HistoryPayloadRecord[]),
      hasMore: false,
      oldestTimestamp: null,
    };
  }

  if (payload && typeof payload === "object") {
    const record = payload as {
      messages?: unknown;
      dreams?: unknown;
      has_more?: unknown;
      has_newer?: unknown;
      oldest_timestamp?: unknown;
    };
    noteDreams(record.dreams);
    const parsedOldest =
      typeof record.oldest_timestamp === "number"
        ? record.oldest_timestamp
        : typeof record.oldest_timestamp === "string"
          ? toEpochSeconds(record.oldest_timestamp)
          : null;
    return {
      messages: Array.isArray(record.messages) ? normalizeRecords(record.messages as HistoryPayloadRecord[]) : [],
      // Modern forward pages expose has_newer; has_more aliases has_older.
      // Legacy servers without an explicit directional boolean used has_more.
      hasMore: direction === "newer" && typeof record.has_newer === "boolean"
        ? record.has_newer : Boolean(record.has_more),
      oldestTimestamp: parsedOldest,
    };
  }

  return {
    messages: [],
    hasMore: false,
    oldestTimestamp: null,
  };
}

export function normalizeHistoryMessages(messages: Message[]): Message[] {
  // Server returns messages in conversation order. We coerce timestamps
  // to be monotonically increasing so that sortMessages (which sorts by
  // timestamp) preserves this conversation order. Without this, concurrent
  // user messages whose responses arrive with later timestamps get
  // re-ordered into user-user-assistant-assistant instead of
  // user-assistant-user-assistant.
  const occurrenceByBase = new Map<string, number>();

  // First pass: parse all timestamps to epoch seconds
  const parsed: (number | null)[] = messages.map((m) =>
    m.timestamp !== undefined && m.timestamp !== null && m.timestamp !== ""
      ? toEpochSeconds(m.timestamp)
      : null
  );

  // Second pass: ensure monotonically increasing timestamps.
  // If message N has a timestamp <= message N-1, bump it to N-1 + 0.001s.
  const mono: (number | null)[] = [...parsed];
  for (let i = 1; i < mono.length; i++) {
    const prev = mono[i - 1];
    const curr = mono[i];
    if (prev !== null && curr !== null && curr <= prev) {
      mono[i] = prev + 0.001;
    }
  }

  return messages.map((message, index) => {
      // Use the monotonic timestamp
      const ts = mono[index];
      const timestamp = ts !== null ? ts : message.timestamp;

      if (message.id) {
        return {
          ...message,
          timestamp,
          animate: false,
        };
      }

      const tsKey = message.timestamp || "no-ts";
      const role = message.role || "unknown";
      const content = (message.content || "").trim();
      const snippet = content.slice(0, 96);
      const base = `${tsKey}:${role}:${hashString(snippet)}`;
      const occurrence = (occurrenceByBase.get(base) || 0) + 1;
      occurrenceByBase.set(base, occurrence);

      return {
        ...message,
        id: `history:${base}:${occurrence}:${index}`,
        timestamp,
        animate: false,
      };
    });
}

export function parseHistoryScope(payload: unknown): { usedUserFilter?: boolean; botId?: string; userId?: string | null } | null {
  if (!payload || typeof payload !== "object") return null;
  const scope = (payload as { scope?: unknown }).scope;
  if (!scope || typeof scope !== "object") return null;
  const s = scope as { usedUserFilter?: unknown; botId?: unknown; userId?: unknown };
  return {
    usedUserFilter: typeof s.usedUserFilter === "boolean" ? s.usedUserFilter : undefined,
    botId: typeof s.botId === "string" ? s.botId : undefined,
    userId: typeof s.userId === "string" || s.userId === null ? s.userId : undefined,
  };
}
