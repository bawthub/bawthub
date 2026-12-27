import { toEpochMs } from "@/lib/dates";

/**
 * TASK-2061: one label rule for every session surface.
 *
 * A session's label is its given name (a user rename or a schedule name),
 * else the first line of its full first message, else its start date. Stored
 * `title_source: "auto"` values are 60-character copies being retired and are
 * never shown. Text is never cut here: surfaces truncate with CSS.
 */

export type SessionInitiatorKind = "user" | "bot" | "schedule" | "system" | "unknown";

export interface SessionInitiator {
  kind: SessionInitiatorKind;
  id: string | null;
}

export interface SessionLabelInput {
  title?: string | null;
  titleSource?: string | null;
  firstMessageText?: string | null;
  initiatedBy?: SessionInitiator | null;
  startedAt?: string | null;
}

const INITIATOR_KINDS = new Set<SessionInitiatorKind>(["user", "bot", "schedule", "system", "unknown"]);

/** Accepts the API's `initiated_by` object; anything else is null. */
export function parseInitiator(value: unknown): SessionInitiator | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { kind?: unknown; id?: unknown };
  if (typeof raw.kind !== "string" || !INITIATOR_KINDS.has(raw.kind as SessionInitiatorKind)) return null;
  return { kind: raw.kind as SessionInitiatorKind, id: typeof raw.id === "string" ? raw.id : null };
}

/** A name someone gave the session; an auto copy is not one. */
export function givenSessionTitle(title?: string | null, titleSource?: string | null): string {
  if (titleSource === "auto" || typeof title !== "string") return "";
  return title.trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Drops the delivery envelope `Message from bot 'x':` when x is `senderBotId`,
 *  for a place that already shows the sender. */
export function withoutSenderEnvelope(text: string, senderBotId?: string | null): string {
  return senderBotId ? text.replace(new RegExp(`^\\s*Message from bot '${escapeRegExp(senderBotId)}':\\s*`), "") : text;
}

/** First non-empty line of the first message, without a bot initiator's envelope. */
export function firstMessageLine(text?: string | null, initiatedBy?: SessionInitiator | null): string {
  if (typeof text !== "string") return "";
  const body = withoutSenderEnvelope(text, initiatedBy?.kind === "bot" ? initiatedBy.id : null);
  const line = body.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? "";
  return line.replace(/\s+/g, " ");
}

export function sessionDateLabel(startedAt?: string | null): string {
  const at = toEpochMs(startedAt);
  if (at === null) return "Untitled conversation";
  const date = new Date(at);
  return `Conversation from ${date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  })}`;
}

export function sessionLabel(input: SessionLabelInput): string {
  return givenSessionTitle(input.title, input.titleSource)
    || firstMessageLine(input.firstMessageText, input.initiatedBy)
    || sessionDateLabel(input.startedAt);
}

/** Short "who started it" text, or null for an ordinary user-started session. */
export function initiatorLabel(initiatedBy?: SessionInitiator | null): string | null {
  switch (initiatedBy?.kind) {
    case "bot": return initiatedBy.id ? `from ${initiatedBy.id}` : "from a bot";
    case "schedule": return "scheduled";
    case "system": return "system";
    default: return null;
  }
}
