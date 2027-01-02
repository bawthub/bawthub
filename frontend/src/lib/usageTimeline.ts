/** TASK-4821: tokens over time, from the same work as the page's totals, so the bars add up to them. */
import { turnParts, type RetroTurn } from "./taskRetro";
import { tokensIn, tokensOf, tokenSum, type Tokens, type UsageCharges } from "./usageSpend";
import { dayStart, localDay, shiftDay } from "./viewerTimeZone";

const HOUR = 3_600_000;

/** Half-open [start, end). `tokens` is null when nothing was used; use that reported no counts has null ones. */
export type TimelinePoint = { start: string; end: string; tokens: Tokens | null };
/** A point's total: 0 when nothing was used, null when its use reported no counts. */
export const pointTotal = ({ tokens }: Pick<TimelinePoint, "tokens">) => tokens === null ? 0 : tokenSum(tokens);
export type UsageTimeline = {
  unit: "hour" | "day";
  /** When the figures were read. Time after it hasn't happened, which is not the same as no use. */
  asOf: string;
  points: TimelinePoint[];
};
/** Each bot's tokens at a timeline's points (TASK-5142). */
export type BotTokens = Record<string, TimelinePoint["tokens"][]>;
export type TimeSlots = Pick<UsageTimeline, "unit"> & { edges: number[] };

/** Equal hours for a day or less (a local day is 23 to 25 of them), otherwise days on `timeZone`'s calendar. */
export function timeSlots(from: string, to: string, timeZone: string): TimeSlots {
  const start = Date.parse(from); const end = Date.parse(to);
  const edges = [start];
  if (end - start <= 25 * HOUR) {
    for (let at = start + HOUR; at < end; at += HOUR) edges.push(at);
    return { unit: "hour", edges: [...edges, end] };
  }
  for (let day = shiftDay(localDay(start, timeZone), 1); dayStart(day, timeZone) < end; day = shiftDay(day, 1)) {
    edges.push(dayStart(day, timeZone));
  }
  return { unit: "day", edges: [...edges, end] };
}

type Use = { slot: number; tokens: Tokens };
function amounts(uses: readonly Use[], length: number): TimelinePoint["tokens"][] {
  const found = Array.from({ length }, (): Tokens | null => null);
  for (const use of uses) {
    if (use.slot < 0 || use.slot >= length) continue;
    const tokens = found[use.slot];
    found[use.slot] = tokens ? tokensOf([{ tokens }, use]) : use.tokens;
  }
  return found;
}
function timelineOf({ unit, edges }: TimeSlots, uses: readonly Use[], now: number): UsageTimeline {
  return {
    unit, asOf: new Date(now).toISOString(),
    points: amounts(uses, edges.length - 1).map((tokens, i) => ({
      start: new Date(edges[i]).toISOString(), end: new Date(edges[i + 1]).toISOString(), tokens })),
  };
}
function usesOf(turn: RetroTurn, edges: readonly number[]): Use[] {
  const at = Date.parse(turn.created_at);
  const slot = edges.findIndex((edge, i) => at >= edge && at < edges[i + 1]);
  return turnParts(turn).map((part) => ({ slot, tokens: tokensIn(part) }));
}

export const usageTimeline = (turns: readonly RetroTurn[], slots: TimeSlots, now = Date.now()): UsageTimeline =>
  timelineOf(slots, turns.flatMap((turn) => usesOf(turn, slots.edges)), now);

/** All of `turns` and `background` together, and each bot's own. Deleted chats aren't in it: they have no counts. */
export function usageByBot(turns: readonly RetroTurn[], background: UsageCharges["background"], slots: TimeSlots, now = Date.now()):
{ usage: UsageTimeline; botTokens: BotTokens } {
  const all: Use[] = [];
  const own = new Map<string, Use[]>();
  const add = (bot: string | null, uses: Use[]) => {
    all.push(...uses);
    if (bot === null) return;
    const seen = own.get(bot);
    if (seen) seen.push(...uses); else own.set(bot, uses);
  };
  for (const turn of turns) add(turn.bot_id, usesOf(turn, slots.edges));
  // A background call that names no bot isn't one bot's work.
  for (const row of background) add(row.bot_id ?? null, [{ slot: row.slot, tokens: tokensIn(row) }]);
  return { usage: timelineOf(slots, all, now),
    botTokens: Object.fromEntries([...own].map(([bot, uses]) => [bot, amounts(uses, slots.edges.length - 1)])) };
}
/** The same graph for one bot. */
export const botTimeline = (usage: UsageTimeline, tokens: BotTokens[string] | undefined): UsageTimeline =>
  ({ ...usage, points: usage.points.map((point, i) => ({ ...point, tokens: tokens?.[i] ?? null })) });
