import type { Message } from "../messageTypes";
import { isSideMessage, type SideChat } from "./sideChatStore";
import { toEpochSeconds } from "@/lib/dates";

export interface SideMarker {
  sessionId: string;
  kind: "start" | "end";
  /** Start only: when Main last replied before the side opened (epoch seconds). */
  mainReplyAt?: number;
}

export interface SideTimeline {
  /** Per index of `messages`: the rows drawn above it. */
  before: (SideMarker[] | undefined)[];
  /** Rows below the newest message. */
  after: SideMarker[];
}

/**
 * Which side each row belongs to, or null for Main. A reply that carries no
 * session or lane of its own (one stopped before any text has no stored row)
 * uses its exact prompt's, since a turn's prompt and reply are stored together.
 */
export function sideSessionsOf(
  messages: readonly Message[],
  state: Parameters<typeof isSideMessage>[1],
  liveSession: (message: Message) => string | undefined,
  /** A message just sent has no stored session yet; it belongs to the open side. */
  openSession?: string,
): (string | null)[] {
  const byId = new Map<string, Message>();
  for (const message of messages) if (message.id) byId.set(message.id, message);
  const own = (message: Message): string | null => {
    const live = liveSession(message);
    return isSideMessage(message, state, live) ? message.sessionId ?? live ?? openSession ?? "side" : null;
  };
  return messages.map((message) => {
    const unknown = message.role === "assistant" && !message.sessionId && !message.lane && !liveSession(message);
    const prompt = unknown && message.replyToMessageId ? byId.get(message.replyToMessageId) : undefined;
    return (prompt && own(prompt)) ?? own(message);
  });
}

const seconds = (value: string | number | null | undefined): number | null =>
  value == null || value === "" ? null : toEpochSeconds(value);

/**
 * Where "Side chat started" and "Side chat ended" go. They follow the clock,
 * but never cut a side's own messages off, and a reply counts from its prompt,
 * so a Main reply that was already running stays above the start.
 *
 * `sideSessions[i]` is the side a message belongs to, or null for Main.
 * `inThread`: one opened conversation, private ones included. The bot's sides
 * happened elsewhere, so only a side with messages here is marked.
 */
export function sideTimeline(
  messages: readonly Message[],
  sideSessions: readonly (string | null)[],
  allSides: readonly SideChat[],
  { hasOlder, hasNewer, inThread = false }: { hasOlder: boolean; hasNewer: boolean; inThread?: boolean },
): SideTimeline {
  const before: SideTimeline["before"] = [];
  const after: SideMarker[] = [];
  const sides = inThread ? allSides.filter((side) => sideSessions.includes(side.session_id)) : allSides;
  if (!sides.length || !messages.length) return { before, after };
  const own = messages.map((message) => seconds(message.timestamp));
  const byId = new Map<string, number>();
  messages.forEach((message, index) => { if (message.id) byId.set(message.id, index); });
  const times = messages.map((message, index) => {
    const prompt = message.replyToMessageId ? byId.get(message.replyToMessageId) : undefined;
    return (prompt != null ? own[prompt] : null) ?? own[index];
  });
  const put = (index: number, marker: SideMarker) => {
    // The oldest loaded row can't tell whether the marker belongs further up.
    if (index === 0 && hasOlder) return;
    if (index < messages.length) (before[index] ??= []).push(marker);
    else if (!hasNewer) after.push(marker);
  };
  const firstFrom = (at: number) => {
    const index = times.findIndex((time) => time != null && time >= at);
    return index < 0 ? messages.length : index;
  };

  for (const side of [...sides].sort((a, b) => (seconds(a.started_at) ?? 0) - (seconds(b.started_at) ?? 0))) {
    const startedAt = seconds(side.started_at);
    const first = sideSessions.indexOf(side.session_id);
    const last = sideSessions.lastIndexOf(side.session_id);
    const start = startedAt == null ? first : first < 0 ? firstFrom(startedAt) : Math.min(firstFrom(startedAt), first);
    if (start >= 0) {
      let mainReplyAt: number | null = null;
      for (let index = start - 1; index >= 0 && mainReplyAt == null; index--) {
        // A reply still running when the side opened isn't what it started from.
        // One watched live has its start as `timestamp` until a reload (TASK-4450).
        const at = seconds(messages[index].completedAt) ?? own[index];
        if (!sideSessions[index] && messages[index].role === "assistant" && at != null && (startedAt == null || at <= startedAt)) mainReplyAt = at;
      }
      put(start, { sessionId: side.session_id, kind: "start", ...(mainReplyAt != null ? { mainReplyAt } : {}) });
    }
    const endedAt = side.status === "ended" ? seconds(side.ended_at) : null;
    if (endedAt != null) put(Math.max(firstFrom(endedAt), last + 1), { sessionId: side.session_id, kind: "end" });
  }
  return { before, after };
}
