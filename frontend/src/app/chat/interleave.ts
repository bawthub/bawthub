/**
 * Interleaved-transcript reconstruction.
 *
 * An agent turn streams assistant text and tool calls in chronological order
 * (text → tool → text → tool → …), but the store keeps the assistant text as
 * one `content` string and the tool calls in a separate bucket. Each tool call
 * carries `textOffset` — the number of assistant-text characters emitted BEFORE
 * it fired (stamped by llm-bawt and persisted, so it's identical live and on
 * reload). `buildParts` slices `content` at those offsets and weaves the tool
 * calls back into place, producing the ordered parts the UI renders.
 *
 * Pure + framework-free so it can be unit-tested in isolation.
 */
import type { ToolActivityCall } from "./activity/agentActivity";
import type { TurnInterrupt } from "./interruptTimeline";
import type { CompactionMarker } from "./status/inlineCompaction";
import { parseTimestamp } from "./history/messageMerge";

export type InterleavePart =
  | { type: "text"; text: string }
  | { type: "tool"; call: ToolActivityCall }
  | { type: "interrupt"; interrupt: TurnInterrupt }
  | { type: "compaction"; compaction: CompactionMarker };

/**
 * One run of model reasoning ("thinking"), stamped with the content offset that
 * was current when it streamed in (the same anchor tool calls use via
 * `textOffset`). `offset` = number of assistant-text characters emitted BEFORE
 * this thinking arrived, so a segment renders just ahead of the bubble/tool it
 * preceded — giving the natural think → tool → bubble → think → … cadence.
 * The flattened reasoning text is persisted for history; these offset segments
 * are session-local and retained only through the live → committed handoff.
 */
export interface ReasoningSegment {
  offset: number;
  text: string;
  /** TASK-3102: tool calls already started when this run began, so thoughts
   *  between tool calls (no answer text in between) keep their own place. */
  tools?: number;
}

/**
 * True when at least one call carries a usable `textOffset`, i.e. the turn can
 * be rendered as an interleaved transcript. When false, callers fall back to
 * the legacy "single text bubble + activity row" layout (legacy/null rows).
 */
export function hasInterleaving(calls: ToolActivityCall[] | undefined | null): boolean {
  if (!calls || calls.length === 0) return false;
  return calls.some((c) => typeof c.textOffset === "number" && Number.isFinite(c.textOffset));
}

/** Sort key for ordering tool calls within a turn: offset, then iteration, then index. */
function orderKey(c: ToolActivityCall): [number, number, number] {
  const off = typeof c.textOffset === "number" && Number.isFinite(c.textOffset) ? c.textOffset : Number.MAX_SAFE_INTEGER;
  return [off, c.iteration ?? 0, c.index ?? 0];
}

/**
 * Resolve an assistant turn's tool calls for interleaving. Tools are bucketed
 * on the PRECEDING user message (index-1), so for an assistant message this
 * returns that user message's calls, AskUserQuestion included — the turn model
 * places each ask at its own chronological slot as a question record. Returns
 * undefined for non-assistant messages or when there's no preceding user
 * message. Array identity from the activity map is preserved so
 * AssistantTurn.memo doesn't thrash.
 */
/** Shared empty result: a fresh `[]` per call would defeat AssistantTurn.memo on every flush. */
const NO_CALLS: ToolActivityCall[] = [];

export function turnToolCalls(
  messages: ReadonlyArray<{ role: string; id?: string; replyToMessageId?: string; localNotice?: boolean }>,
  index: number,
  activityByMessage: Record<string, ToolActivityCall[]>,
): ToolActivityCall[] | undefined {
  const msg = messages[index];
  if (!msg || msg.role !== "assistant") return undefined;

  // Canonical rows carry the exact triggering user-message UUID. Adjacency is
  // retained only for legacy rows written before reply links existed.
  const sourceMessageId = msg.replyToMessageId || (() => {
    if (index <= 0 || msg.localNotice) return undefined;
    const previous = messages[index - 1];
    return previous?.role === "user" ? previous.id : undefined;
  })();
  if (!sourceMessageId) return undefined;

  return activityByMessage[sourceMessageId] || NO_CALLS;
}

export interface BuildPartsOptions {
  /**
   * The turn is still streaming live. When true, a tool whose `textOffset` is
   * AHEAD of the text received so far is DEFERRED rather than placed.
   *
   * Why: tool calls (with `textOffset`) arrive over the Redis SSE channel,
   * while the assistant text arrives — throttled — over a separate HTTP stream.
   * The tool event routinely lands before the text reaches its offset. Clamping
   * the tool onto the partial text (the `else` path below) then splits off a
   * 1-token fragment that renders as its own little bubble before snapping back
   * a frame later — the "token bleeds into a separate bubble" race. Deferring
   * keeps the received text as one contiguous block and drops the tool into its
   * real spot once the text catches up (≤ one throttle tick). Nothing is hidden
   * or dropped: the tool simply renders at its anchor instead of ahead of it,
   * and it only ever GROWS into place (monotonic — no flicker).
   *
   * Only applied while streaming. At commit (streaming false) we keep clamping,
   * so a finalized turn whose text was cleaned/trimmed shorter than a stamped
   * offset still renders every tool (at the end) rather than dropping it.
   */
  streaming?: boolean;
}

/**
 * Build the ordered render parts for one assistant turn.
 *
 * @param content   The full assistant response text for the turn.
 * @param calls     The turn's tool calls (each ideally carrying `textOffset`).
 * @param options   See {@link BuildPartsOptions} (`streaming` defer behavior).
 * @returns ordered [{text} | {tool} | …] parts. If no call has a `textOffset`,
 *          returns a single text part (graceful legacy fallback) — the caller
 *          can detect this and keep the old layout.
 */
export function buildParts(
  content: string,
  calls: ToolActivityCall[] | undefined | null,
  options: BuildPartsOptions = {},
  interrupts: TurnInterrupt[] = [],
  compactions: readonly CompactionMarker[] = [],
): InterleavePart[] {
  const text = content ?? "";

  if (!hasInterleaving(calls) && interrupts.length === 0 && compactions.length === 0) {
    return text ? [{ type: "text", text }] : [];
  }

  type AnchoredItem =
    | { kind: "tool"; offset: number; call: ToolActivityCall }
    | { kind: "interrupt"; offset: number; interrupt: TurnInterrupt }
    | { kind: "compaction"; offset: number; compaction: CompactionMarker };
  const toolItems: AnchoredItem[] = hasInterleaving(calls)
    ? (calls ?? []).map((call) => ({
        kind: "tool",
        offset: orderKey(call)[0],
        call,
      }))
    : [];
  const interruptItems: AnchoredItem[] = interrupts.map((interrupt) => ({
    kind: "interrupt",
    offset: interrupt.offset,
    interrupt,
  }));
  const compactionItems: AnchoredItem[] = compactions.map((compaction) => ({
    kind: "compaction",
    offset: compaction.offset,
    compaction,
  }));
  // Timestamp breaks same-offset ties across channels. If timing is unavailable,
  // preserve the established tool-before-interrupt ordering at that boundary.
  // Tools carry ISO strings while messages carry epoch seconds (number or
  // numeric string), so both go through parseTimestamp onto one scale; a raw
  // seconds-vs-milliseconds compare put every steer above the tool it followed.
  const itemTimestamp = (item: AnchoredItem): number => {
    const raw = item.kind === "tool" ? item.call.createdAt
      : item.kind === "compaction" ? item.compaction.startedAt : item.interrupt.message.timestamp;
    const parsed = raw == null || raw === "" ? null : parseTimestamp(raw);
    return parsed != null && Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
  };
  const kindOrder = { tool: 0, compaction: 1, interrupt: 2 };
  const ordered = [...toolItems, ...compactionItems, ...interruptItems].sort((a, b) => {
    if (a.offset !== b.offset) return a.offset - b.offset;
    const byTime = itemTimestamp(a) - itemTimestamp(b);
    if (Number.isFinite(byTime) && byTime !== 0) return byTime;
    if (a.kind !== b.kind) return kindOrder[a.kind] - kindOrder[b.kind];
    if (a.kind === "tool" && b.kind === "tool") {
      const ka = orderKey(a.call);
      const kb = orderKey(b.call);
      return ka[1] - kb[1] || ka[2] - kb[2];
    }
    const aId = a.kind === "interrupt" ? a.interrupt.message.id ?? "" : "";
    const bId = b.kind === "interrupt" ? b.interrupt.message.id ?? "" : "";
    return aId.localeCompare(bId);
  });

  const parts: InterleavePart[] = [];
  let cursor = 0;
  const len = text.length;

  // Snap a mid-word cut point forward to the nearest real boundary.
  //
  // `textOffset` is stamped server-side the instant the tool_call event
  // crosses llm-bawt's stream interceptor, a few chars BEFORE the already-
  // generated lead-in text finishes flowing through the char counter — so the
  // persisted offset lands 1-4 chars short, INSIDE a word ("...Both fixes pro"
  // | "ven on dev HMR"). We write in complete sentences: a tool call fires at a
  // real break — end of a word, a clause/sentence terminator, or a newline —
  // never in the dead middle of a token. So when a cut lands mid-word, advance
  // it to the end of that word (plus any trailing punctuation glued to it).
  // Nothing is deleted; the boundary just moves to where grammar says it should
  // be. Bounded so a genuinely-off offset (not this race) can't drag a tool card
  // across half a sentence — if the "word" runs longer than the window, bail and
  // slice at the raw offset. Historical offsets are immutable, so this heals old
  // turns on every reload as well as new ones.
  const WORD = /[\p{L}\p{N}]/u;
  const GLUE = /[.,:;!?)"'’”]/u; // sentence/clause punctuation that hugs a word
  const MAX_SNAP = 16;

  // True when a cut sits INSIDE a word — a word char on both sides of it.
  const isMidWord = (off: number): boolean =>
    off > 0 && off < len && WORD.test(text[off - 1]) && WORD.test(text[off]);

  // The lead-in word at a mid-word cut is COMPLETE within the received text iff,
  // walking forward from the cut, we hit a non-word char before the end (bounded
  // by the snap window). While streaming, an incomplete (still-forming) trailing
  // word means we must DEFER the tool rather than split a half-formed token.
  const wordComplete = (off: number): boolean => {
    let i = off;
    while (i < len && i - off < MAX_SNAP && WORD.test(text[i])) i++;
    return i < len && !WORD.test(text[i]);
  };

  const snapToBoundary = (off: number): number => {
    if (off <= 0 || off >= len) return off;
    if (!isMidWord(off)) return off; // already at a real boundary
    let i = off;
    while (i < len && i - off < MAX_SNAP && WORD.test(text[i])) i++;
    if (i - off >= MAX_SNAP && i < len && WORD.test(text[i])) return off; // word too long → not the race
    while (i < len && GLUE.test(text[i])) i++; // absorb trailing punctuation
    return i;
  };

  const pushText = (from: number, to: number) => {
    if (to <= from) return;
    // A reconstructed text segment must never begin with orphaned word-tail
    // characters leaked from the previous segment.
    //
    // The trailing colon (and sometimes 1-3 preceding letters) of a tool
    // lead-in ("…actual code token:") is streamed *after* the tool_call
    // event, so those characters aren't counted before the tool's
    // `textOffset` is stamped (llm-bawt chat_streaming.py ~L1764). The
    // persisted offset therefore lands 1-4 chars short and the tail slices
    // into the head of the *next* segment, rendering as an orphaned "n:" or
    // "e:" bubble.  The offsets are immutable history, so we heal it here at
    // read time — the one place offsets become segments.
    //
    // Strip up to 4 lowercase tail-of-word letters followed by a colon that
    // precedes whitespace or end-of-string. Emoji shortcodes (":smile:") are
    // untouched because their colon is NOT followed by whitespace.
    // Only heal when the cut actually split a word (previous char is a word
    // char); at a clean boundary a leading "fix: …" / "note: …" is real text.
    const raw = text.slice(from, to);
    const cutMidWord = from > 0 && WORD.test(text[from - 1]);
    const seg = cutMidWord ? raw.replace(/^[a-z]{0,4}:(?=\s|$)\s*/, "") : raw;
    if (seg.trim().length === 0) return; // skip blank gaps between adjacent tools
    parts.push({ type: "text", text: seg });
  };

  let runningCompaction = ordered.find((item) => item.kind === "compaction" && item.compaction.state === "compacting");
  for (const item of ordered) {
    const raw = item.offset;
    const hasOffset = typeof raw === "number" && Number.isFinite(raw);
    // Live: the text stream hasn't reached this item's anchor yet. Defer it —
    // and, since `ordered` is offset-sorted, everything after it — until text
    // catches up. Interrupt offsets are snapshots and normally never lead text,
    // but the same guard keeps replayed state safe.
    if (options.streaming && hasOffset && raw > len) break;
    // Clamp: a finite offset bounded to [cursor, len]; non-finite → at the end.
    const clamped = hasOffset ? Math.max(cursor, Math.min(raw, len)) : len;
    // Live + the cut lands mid-word + the lead-in word hasn't fully arrived yet
    // → DEFER rather than split a half-formed word into its own bubble.
    if (options.streaming && hasOffset && isMidWord(clamped) && !wordComplete(clamped)) break;
    const off = hasOffset ? snapToBoundary(clamped) : clamped;
    pushText(cursor, off);
    if (item.kind === "tool") parts.push({ type: "tool", call: item.call });
    else if (item.kind === "compaction") parts.push({ type: "compaction", compaction: item.compaction });
    else parts.push({ type: "interrupt", interrupt: item.interrupt });
    if (item === runningCompaction) runningCompaction = undefined;
    cursor = off;
  }

  // Trailing text after the last anchored item.
  pushText(cursor, len);
  // A running compaction is what is happening now: show it at the end rather
  // than hold it back until late text reaches its offset.
  if (options.streaming && runningCompaction?.kind === "compaction") {
    parts.push({ type: "compaction", compaction: runningCompaction.compaction });
  }

  return parts;
}

/**
 * TASK-3118: rebuild a saved reply's reasoning runs from the reasoning offset
 * each top-level tool call recorded, so a reloaded reply shows thought, steps,
 * thought like it did live. Null when no call carries an offset (legacy turns
 * keep one Thought row before the answer).
 */
export function reasoningSegmentsFromCalls(
  reasoning: string | null | undefined,
  calls: ReadonlyArray<{ reasoningOffset?: number; textOffset?: number; parentToolUseId?: string }>,
): ReasoningSegment[] | null {
  if (!reasoning) return null;
  const top = calls.filter((c) => !c.parentToolUseId);
  if (!top.some((c) => typeof c.reasoningOffset === "number")) return null;
  const segs: ReasoningSegment[] = [];
  let start = 0;
  let textAt = 0;
  const flush = (end: number, tools: number) => {
    const text = reasoning.slice(start, end);
    if (text.trim()) segs.push({ offset: textAt, text, tools });
    start = Math.max(start, end);
  };
  top.forEach((c, i) => {
    if (typeof c.reasoningOffset === "number") flush(Math.min(c.reasoningOffset, reasoning.length), i);
    if (typeof c.textOffset === "number") textAt = c.textOffset;
  });
  flush(reasoning.length, top.length);
  return segs.length ? segs : null;
}
