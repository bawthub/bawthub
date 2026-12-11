import type { Message } from "../messageTypes";
import { mergeMessageAuthor } from "../messageAuthor";

/** Role priority for tiebreaking: user messages sort before assistant/system
 *  when timestamps are equal. This prevents optimistic local-assistant-*
 *  messages from appearing before their paired user message when clock skew
 *  between browser and server causes overlapping timestamps. */
const ROLE_ORDER: Record<string, number> = { user: 0, system: 1, assistant: 2 };

export function sortMessages(messages: Message[]): Message[] {
  return messages
    .map((message, index) => ({
      message,
      index,
      ts: message.timestamp ? parseTimestamp(message.timestamp) : null,
      id: message.id ?? "",
      role: message.role,
    }))
    .sort((a, b) => {
      if (a.ts === null && b.ts === null) {
        if (a.id && b.id && a.id !== b.id) return a.id.localeCompare(b.id);
        return a.index - b.index;
      }
      if (a.ts === null) return 1;
      if (b.ts === null) return -1;
      if (a.ts !== b.ts) return a.ts - b.ts;
      // Same timestamp: user messages sort before assistant messages
      const roleA = ROLE_ORDER[a.role] ?? 1;
      const roleB = ROLE_ORDER[b.role] ?? 1;
      if (roleA !== roleB) return roleA - roleB;
      if (a.id && b.id && a.id !== b.id) return a.id.localeCompare(b.id);
      return a.index - b.index;
    })
    .map((entry) => entry.message);
}

/**
 * Deduplicate messages by ID and reconcile local-* optimistic messages
 * with their server equivalents (which arrive with different IDs).
 *
 * Priority: server IDs (UUIDs) > synthetic history:* IDs > local-* IDs.
 * When a local-* message matches a server message by role + content AND
 * the server row is same-or-newer in time (see
 * DEDUPE_FINGERPRINT_BACKWARD_SLACK_S), the local version is dropped in
 * favor of the server version.  The time guard is load-bearing: repeated
 * message content ("/new", the session-reset confirmation, "ok") must NOT
 * collapse a fresh local message into an old server row from a previous
 * occurrence.
 *
 * Attachment hardening: a dropped duplicate's `attachments` /
 * `imageDataUrls` are forwarded onto the kept message when the kept one
 * lacks them.  This protects against a "image disappears post-send,
 * comes back after refresh" race where the freshly-persisted server
 * message round-trips through `/v1/history` before its `attachments`
 * JSONB is fully hydrated — the in-memory optimistic copy had them, the
 * server copy doesn't yet, dedupe used to silently drop the local one
 * and we'd lose the image until the next reload.
 */
/**
 * How much OLDER (seconds) a server row may be than a local-* message and
 * still count as its persisted copy.  Repeated messages are common ("/new",
 * "Session reset. Ready for a new conversation.", "ok", …) — without this
 * guard, a fresh local message collapses into an OLD server row from a
 * previous occurrence anywhere in the buffer and vanishes from the tail.
 *
 * Deliberately asymmetric: server rows NEWER than the local message always
 * match.  Agent turns commit the local copy at userMsgTs+1ms but the server
 * persists the assistant row at turn END — minutes later for long runs — so
 * a symmetric window would block the legitimate local→server replacement
 * and leave duplicates.
 *
 * The backward slack must cover ONLY browser↔server clock skew: the server
 * persists a row strictly AFTER the client creates the local copy, so in
 * real time the server row is always newer.  Persist latency pushes the
 * server timestamp LATER, never earlier — it needs no slack.  Keep this
 * small: every second of slack is a window in which a *previous identical
 * message* (e.g. running /new twice in a row) wrongly absorbs the fresh
 * local message and the new bubble vanishes from the tail.
 */
const DEDUPE_FINGERPRINT_BACKWARD_SLACK_S = 8;

/**
 * Shared time guard for local-*→server fingerprint matching.  True when a
 * server row's timestamp is plausibly the persisted copy of a local message
 * (same-or-newer, with small backward slack for clock skew).  Unparseable
 * timestamps match conservatively (preserves the legacy always-drop
 * behavior for malformed data).
 */
export function serverTsCouldBePersistedCopy(localTs: number | null, serverTs: number | null): boolean {
  if (localTs === null || serverTs === null) return true;
  return serverTs >= localTs - DEDUPE_FINGERPRINT_BACKWARD_SLACK_S;
}

export function deduplicateMessages(messages: Message[]): Message[] {
  // Phase 1: Build a content fingerprint index of non-local messages
  // so we can detect when a local-* message has a server equivalent.
  // Track EVERY server version per fingerprint (not just the first) so a
  // local message is matched against the temporally-nearest server row,
  // not whichever identical-content row happens to be oldest.
  const serverByFingerprint = new Map<string, Message[]>();
  for (const msg of messages) {
    if (msg.id && !msg.id.startsWith("local-")) {
      const fp = `${msg.role}:${(msg.content || "").trim().slice(0, 128)}`;
      const bucket = serverByFingerprint.get(fp);
      if (bucket) bucket.push(msg);
      else serverByFingerprint.set(fp, [msg]);
    }
  }

  /** True when a server message with the same fingerprint is plausibly the
   *  persisted copy of this local message: same-or-newer timestamp (with
   *  backward slack for clock skew).  A server row substantially OLDER than
   *  the local message is a previous occurrence of identical content, not
   *  this message's persisted copy. */
  const hasNearbyServerEquivalent = (local: Message, fp: string): boolean => {
    const bucket = serverByFingerprint.get(fp);
    if (!bucket) return false;
    const localTs = local.timestamp != null ? parseTimestamp(local.timestamp) : null;
    // No usable local timestamp — fall back to the old behavior (drop).
    if (localTs === null) return true;
    return bucket.some((server) => {
      const serverTs = server.timestamp != null ? parseTimestamp(server.timestamp) : null;
      return serverTsCouldBePersistedCopy(localTs, serverTs);
    });
  };

  // Phase 2: Deduplicate by ID, dropping local-* messages that have
  // server equivalents, and keeping the latest version of each ID.
  // Track every dropped duplicate by ID and by fingerprint so we can
  // merge attachments forward onto the kept winner.
  const seen = new Map<string, number>(); // id → index in `result`
  const droppedByFingerprint = new Map<string, Message[]>();
  const droppedById = new Map<string, Message[]>();
  const result: Message[] = [];

  for (const msg of messages) {
    const id = msg.id;
    if (!id) {
      // Messages without IDs always pass through (rare edge case)
      result.push(msg);
      continue;
    }

    // Skip duplicates by ID — but remember the duplicate so we can
    // forward attachments onto the kept copy.
    if (seen.has(id)) {
      const bucket = droppedById.get(id) || [];
      bucket.push(msg);
      droppedById.set(id, bucket);
      continue;
    }
    seen.set(id, -1); // placeholder; real index set below if pushed

    // Drop local-* messages that have a server equivalent — but
    // remember the dropped local so its attachments survive into the
    // server-id winner.
    if (id.startsWith("local-")) {
      const fp = `${msg.role}:${(msg.content || "").trim().slice(0, 128)}`;
      if (hasNearbyServerEquivalent(msg, fp)) {
        const bucket = droppedByFingerprint.get(fp) || [];
        bucket.push(msg);
        droppedByFingerprint.set(fp, bucket);
        continue;
      }
    }

    seen.set(id, result.length);
    result.push(msg);
  }

  // Phase 3: forward fields missing from the kept winner.
  if (droppedById.size > 0 || droppedByFingerprint.size > 0) {
    for (let i = 0; i < result.length; i++) {
      const kept = result[i];
      if (!kept.id) continue;

      const sources: Message[] = [];
      const fpBucket = droppedByFingerprint.get(
        `${kept.role}:${(kept.content || "").trim().slice(0, 128)}`,
      );
      if (fpBucket) sources.push(...fpBucket);
      const idBucket = droppedById.get(kept.id);
      if (idBucket) sources.push(...idBucket);

      if (sources.length === 0) continue;

      let attachments = kept.attachments;
      let imageDataUrls = kept.imageDataUrls;
      let tokenUsage = kept.tokenUsage;
      let completedAt = kept.completedAt;
      let interruptSourceMessageId = kept.interruptSourceMessageId;
      let interruptContentOffset = kept.interruptContentOffset;
      let author = kept.author;
      let scheduler = kept.scheduler;
      let approvalNotice = kept.approvalNotice;
      let sessionResumption = kept.sessionResumption;
      // Stored session is identity-bound (TASK-2749): learn it only from the
      // same id, and a source without one never erases a known value.
      let sessionId = kept.sessionId;
      // Preserve display-only reasoning across stream/history handoffs.
      let reasoning = kept.reasoning;
      let reasoningSegments = kept.reasoningSegments;
      let stopped = kept.stopped;
      // Keep the virtualizer key stable across local → server id replacement.
      let clientKey = kept.clientKey;
      const keptIsServerId = !kept.id?.startsWith("local-");
      for (const src of sources) {
        if (
          clientKey === undefined &&
          keptIsServerId &&
          src.id &&
          src.id.startsWith("local-")
        ) {
          clientKey = src.id;
        }
        if ((!attachments || attachments.length === 0) && src.attachments && src.attachments.length > 0) {
          attachments = src.attachments;
        }
        if ((!imageDataUrls || imageDataUrls.length === 0) && src.imageDataUrls && src.imageDataUrls.length > 0) {
          imageDataUrls = src.imageDataUrls;
        }
        if (!tokenUsage && src.tokenUsage) {
          tokenUsage = src.tokenUsage;
        }
        if (!completedAt && src.completedAt) {
          completedAt = src.completedAt;
        }
        if (!interruptSourceMessageId && src.interruptSourceMessageId) {
          interruptSourceMessageId = src.interruptSourceMessageId;
        }
        if (interruptContentOffset === undefined && src.interruptContentOffset !== undefined) {
          interruptContentOffset = src.interruptContentOffset;
        }
        author = mergeMessageAuthor(author, src.author);
        // Origin is identity-bound: never copy it via a text fingerprint.
        // A fresh explicit null (different owner / no longer linked) clears it.
        if (kept.role === "user" && src.id === kept.id && src.scheduler !== undefined) {
          scheduler = sameValue(scheduler, src.scheduler) ? scheduler : src.scheduler;
        }
        if (kept.role === "user" && src.id === kept.id && src.approvalNotice !== undefined) {
          approvalNotice = sameValue(approvalNotice, src.approvalNotice) ? approvalNotice : src.approvalNotice;
        }
        if (kept.role === "user" && src.id === kept.id && src.sessionResumption !== undefined) {
          sessionResumption = sameValue(sessionResumption, src.sessionResumption) ? sessionResumption : src.sessionResumption;
        }
        if (!sessionId && src.sessionId && src.id === kept.id) {
          sessionId = src.sessionId;
        }
        if (!reasoning && src.reasoning) {
          reasoning = src.reasoning;
        }
        if ((!reasoningSegments || reasoningSegments.length === 0) && src.reasoningSegments?.length) {
          reasoningSegments = src.reasoningSegments;
        }
        if (!stopped && src.stopped) {
          stopped = src.stopped;
        }
      }
      if (
        attachments !== kept.attachments ||
        imageDataUrls !== kept.imageDataUrls ||
        clientKey !== kept.clientKey ||
        tokenUsage !== kept.tokenUsage ||
        completedAt !== kept.completedAt ||
        interruptSourceMessageId !== kept.interruptSourceMessageId ||
        interruptContentOffset !== kept.interruptContentOffset ||
        author !== kept.author ||
        scheduler !== kept.scheduler ||
        approvalNotice !== kept.approvalNotice ||
        sessionResumption !== kept.sessionResumption ||
        sessionId !== kept.sessionId ||
        reasoning !== kept.reasoning ||
        reasoningSegments !== kept.reasoningSegments ||
        stopped !== kept.stopped
      ) {
        result[i] = {
          ...kept,
          attachments,
          imageDataUrls,
          clientKey,
          tokenUsage,
          completedAt,
          interruptSourceMessageId,
          interruptContentOffset,
          author,
          scheduler,
          approvalNotice,
          sessionResumption,
          ...(sessionId ? { sessionId } : {}),
          reasoning,
          reasoningSegments,
          ...(stopped ? { stopped } : {}),
        };
      }
    }
  }

  return result;
}

export function parseTimestamp(value: string | number): number | null {
  if (typeof value === "number") {
    return value > 10_000_000_000 ? value / 1000 : value;
  }
  const trimmed = value.trim();
  const normalized =
    /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?$/.test(trimmed)
      ? `${trimmed.replace(" ", "T")}Z`
      : trimmed;
  const numeric = Number(normalized);
  if (Number.isFinite(numeric)) {
    return numeric > 10_000_000_000 ? numeric / 1000 : numeric;
  }
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed / 1000 : null;
}

/** TASK-3013: keep the existing object when a re-parsed value is equal. */
function sameValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}
