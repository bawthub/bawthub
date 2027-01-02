import { toEpochSeconds } from "@/lib/dates";
import type { InterleavePart } from "../interleave";
import type { Message } from "../messageTypes";

/** A line said within this many characters of a text's start came before it: a
 *  word or two can be written before the first one is heard. */
const TEXT_START_SLACK = 16;

/** How much of its reply was on this page when a line was first heard. The page
 *  goes by this for as long as it is open, so the saved line lands where the
 *  live one was. */
const writtenHere = new Map<string, number>();

const seconds = (raw: string | number | undefined): number => (raw == null || raw === "" ? NaN : toEpochSeconds(raw) ?? NaN);

/** When a part happened; NaN if that isn't known. */
function partTime(part: InterleavePart): number {
  if (part.type === "tool") return seconds(part.call.createdAt);
  if (part.type === "interrupt") return seconds(part.interrupt.message.sentAt ?? part.interrupt.message.timestamp);
  return part.type === "compaction" ? seconds(part.compaction.startedAt) : NaN;
}

/** Where each text part starts in the whole reply. */
function textStarts(parts: readonly InterleavePart[], content: string): number[] {
  let from = 0;
  return parts.map((part) => {
    if (part.type !== "text") return from;
    const start = Math.max(from, content.indexOf(part.text, from));
    from = start + part.text.length;
    return start;
  });
}

/**
 * TASK-4865: puts what Narrator said between the steps of the reply it told,
 * in the order it all happened: after every step before it, before the first
 * one after it. Lines with nothing between them are one bubble. A text is never
 * split, so a line said while one was being written goes under it.
 */
export function insertNarration(parts: InterleavePart[], content: string, lines: readonly Message[]): InterleavePart[] {
  const starts = textStarts(parts, content);
  /** Lines by the part they go before; the last slot is the reply's end. */
  const slots = new Map<number, Message[]>();
  let earliest = 0;
  for (const line of [...lines].sort((a, b) => seconds(a.timestamp) - seconds(b.timestamp) || 0)) {
    const slot = Math.max(earliest, slotFor(line, parts, starts, content.length, earliest));
    earliest = slot;
    slots.set(slot, [...(slots.get(slot) ?? []), line]);
  }
  const placed: InterleavePart[] = [];
  for (let i = 0; i <= parts.length; i++) {
    const said = slots.get(i);
    if (said) placed.push({ type: "narration", lines: said });
    if (i < parts.length) placed.push(parts[i]!);
  }
  return placed;
}

function slotFor(line: Message, parts: readonly InterleavePart[], starts: readonly number[], written: number, from: number): number {
  const saved = line.interruptContentOffset;
  // Saved before lines kept their place: told all at once, under the reply.
  if (saved === undefined && line.tellsMessageId) return parts.length;
  if (saved === Infinity && !writtenHere.has(line.id!)) writtenHere.set(line.id!, written);

  // Never above the words it answers.
  const told = line.tellsMessageId ? parts.findIndex((part) => part.type === "interrupt" && part.interrupt.message.id === line.tellsMessageId) : -1;
  const first = Math.max(from, told + 1);
  const at = seconds(line.timestamp);
  const next = parts.findIndex((part, i) => i >= first && partTime(part) > at);
  const slot = next < 0 ? parts.length : next;
  if (saved === undefined) return slot;

  const toldPart = parts[told];
  const base = toldPart?.type === "interrupt" ? toldPart.interrupt.offset : 0;
  const offset = writtenHere.get(line.id!) ?? base + saved;
  const before = slot - 1;
  return before >= first && parts[before]!.type === "text" && offset <= starts[before]! + TEXT_START_SLACK ? before : slot;
}
