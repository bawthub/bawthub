/**
 * TASK-3497 lite mode: moving a bot between "streamed in full" and "metadata
 * only" without losing or doubling a frame.
 *
 * Promotion (a bot came on screen): the server's `hello` echoes the applied
 * focus set and, per newly focused bot stream, its effective read position
 * (the watermark). The client pins its resume cursor there, buffers every
 * frame of that stream, reloads the bot's history, then unpins and drains the
 * buffer through the normal dispatcher, so admission, dedupe and cursor
 * recording each happen exactly once per frame. A reconnect or stream error
 * mid-promotion discards the buffer; the pinned cursor makes the server
 * replay those frames on the next connection, where promotion restarts.
 *
 * Demotion (a bot left the screen): its cached transcript is dropped when it
 * is idle and has nothing recent, so its next open loads fresh.
 */
import { isLiteMode } from "./liteMode";
import { isFocused } from "./focusRegistry";
import { isBotDisplayed } from "../threads/currentDisplayedThread";
import { pinResumeCursor, unpinResumeCursor } from "./resumeCursor";

export const LITE_HEAVY_TYPES = new Set([
  "text_delta", "reasoning_delta", "tool_event", "file_changed",
  "subagent_started", "subagent_progress", "subagent_done", "subagent_model",
  "llm_response", "upstream_status", "steer_message", "response_audio", "turn_usage",
]);

export interface LiteHello {
  lite_focus?: unknown;
  watermarks?: unknown;
}

export interface PromotionDeps {
  /** Reload the bot's history; resolves once it has landed (or given up). */
  hydrate: (bot: string) => Promise<void>;
  /** Re-dispatch one buffered raw frame through the normal dispatcher. */
  redispatch: (raw: string) => void;
  /** True when the hydrated state already holds this turn as complete. */
  turnCovered?: (bot: string, turn: string) => boolean;
  /** Drop a demoted bot's cached transcript if it's safe to. */
  evict: (bot: string) => void;
}

interface Promotion {
  bot: string;
  stream: string;
  gen: number;
  buffer: { raw: string; type: string; turn: string }[];
  /** Interrupted: waiting for the next hello to restart. */
  stalled: boolean;
}

const promotions = new Map<string, Promotion>(); // by stream key
let applied: Set<string> | null = null; // focus set the server last applied
let generation = 0;

function streamOf(data: unknown): string | null {
  const cursor = (data as { cursor?: unknown } | null)?.cursor;
  return Array.isArray(cursor) && typeof cursor[0] === "string" ? cursor[0] : null;
}

/** On every lite `hello`: start promotions for newly focused bots (and any
 *  interrupted ones), and demote bots that left the focus set. */
export function onLiteHello(hello: LiteHello, deps: PromotionDeps): void {
  const focus = new Set(Array.isArray(hello.lite_focus) ? hello.lite_focus.filter((b): b is string => typeof b === "string") : []);
  const marks = (hello.watermarks && typeof hello.watermarks === "object" ? hello.watermarks : {}) as Record<string, unknown>;
  const previous = applied;
  applied = focus;
  if (previous) for (const bot of previous) if (!focus.has(bot)) deps.evict(bot);
  for (const p of [...promotions.values()]) {
    if (focus.has(p.bot)) continue;
    promotions.delete(p.stream); // left the screen before it finished
    unpinResumeCursor(p.stream);
  }
  for (const [stream, id] of Object.entries(marks)) {
    if (typeof id !== "string") continue;
    const bot = botOfStream(stream);
    if (!bot || !focus.has(bot)) continue;
    const existing = promotions.get(stream);
    const fresh = previous === null ? false : !previous.has(bot);
    if (!fresh && !existing?.stalled) continue;
    startPromotion(bot, stream, existing ? null : id, deps);
  }
}

function botOfStream(stream: string): string | null {
  const m = /^events:(.+):[^:]+$/.exec(stream);
  return m ? m[1] : null;
}

function startPromotion(bot: string, stream: string, watermark: string | null, deps: PromotionDeps): void {
  // An interrupted promotion keeps its original pin: that position is at or
  // before every frame it had buffered, so the server already replayed them.
  if (watermark !== null) pinResumeCursor(stream, watermark);
  const p: Promotion = { bot, stream, gen: ++generation, buffer: [], stalled: false };
  promotions.set(stream, p);
  void deps.hydrate(bot).catch(() => {}).then(() => finish(p, deps));
}

function finish(p: Promotion, deps: PromotionDeps): void {
  if (promotions.get(p.stream) !== p || p.stalled) return; // superseded
  promotions.delete(p.stream);
  unpinResumeCursor(p.stream);
  // Skip a buffered frame only when the hydrated state proves it covers it
  // (its turn was already complete before the drain). Everything else replays;
  // admission dedupes the rest.
  const covered = new Set(p.buffer.filter((f) => f.turn && deps.turnCovered?.(p.bot, f.turn)).map((f) => f.turn));
  for (const f of p.buffer) {
    // Only transcript projections are suppressed; audio, tools etc. replay.
    if (covered.has(f.turn) && (f.type === "text_delta" || f.type === "reasoning_delta")) continue;
    deps.redispatch(f.raw);
  }
}

/** True when the frame was taken into a promotion buffer (caller returns). */
/** Dispatcher gate, before admission: true means drop/defer this frame. */
export function liteGate(raw: string, data: { _type?: string; bot_id?: string } | null, fromBuffer?: boolean): boolean {
  if (data?._type === "cursor_checkpoint") return true;
  if (!fromBuffer && bufferIfPromoting(raw, data)) return true;
  return isLiteMode() && !!data?._type && LITE_HEAVY_TYPES.has(data._type) && !!data.bot_id
    && !isFocused(data.bot_id) && !isBotDisplayed(data.bot_id);
}

export function bufferIfPromoting(raw: string, data: unknown): boolean {
  const stream = streamOf(data);
  if (!stream) return false;
  const p = promotions.get(stream);
  if (!p || p.stalled) return false;
  const d = data as { _type?: unknown; turn_id?: unknown };
  p.buffer.push({ raw, type: typeof d._type === "string" ? d._type : "", turn: typeof d.turn_id === "string" ? d.turn_id : "" });
  return true;
}

/** The connection dropped or errored: buffered frames are discarded and the
 *  pins stay, so the next connection replays them and promotion restarts. */
export function interruptPromotions(): void {
  for (const p of promotions.values()) {
    p.stalled = true;
    p.buffer = [];
  }
}

/** Lite mode was switched off: forget everything and release pins. */
export function resetLitePromotion(): void {
  for (const p of promotions.values()) unpinResumeCursor(p.stream);
  promotions.clear();
  applied = null;
}

export function isPromoting(stream: string): boolean {
  const p = promotions.get(stream);
  return !!p && !p.stalled;
}
