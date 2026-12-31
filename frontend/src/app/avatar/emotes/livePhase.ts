import type { EmoteKind } from "./emoteState";

/**
 * TASK-3574: what each bot's server-side turns are doing, from the app stream's
 * turn events, so the avatar marks show for turns started anywhere (another
 * tab, voice, an agent task), not only ones this tab sent. Read each animation
 * frame by EmoteAnchor; no React state, no requests.
 */
interface TurnPhase {
  tools: Set<string>;
  writing: boolean;
  at: number;
}

const byBot = new Map<string, Map<string, TurnPhase>>();
/** Bots whose last seen turn finished: still "busy" (e.g. reading the reply
 *  aloud) is not thinking, so no default mark for them. */
const finished = new Set<string>();
/** A turn we never saw finish (missed frame) stops counting after this long. */
const STALE_MS = 15 * 60_000;

interface LiveFrame {
  _type?: unknown;
  event?: unknown;
  bot_id?: unknown;
  turn_id?: unknown;
  call_id?: unknown;
}

function turnOf(bot: string, turn: string, now: number): TurnPhase {
  let turns = byBot.get(bot);
  if (!turns) byBot.set(bot, (turns = new Map()));
  let t = turns.get(turn);
  if (!t) turns.set(turn, (t = { tools: new Set(), writing: false, at: now }));
  t.at = now;
  return t;
}

/** Feed one admitted app-stream frame. */
export function noteLiveTurnEvent(data: LiveFrame | null | undefined, now = Date.now()): void {
  if (!data || typeof data.bot_id !== "string" || typeof data.turn_id !== "string") return;
  const bot = data.bot_id;
  const turn = data.turn_id;
  if (data._type !== "turn_complete") finished.delete(bot);
  switch (data._type) {
    case "turn_start":
    case "reasoning_delta":
      turnOf(bot, turn, now).writing = false;
      return;
    case "text_delta":
      turnOf(bot, turn, now).writing = true;
      return;
    case "tool_event": {
      const t = turnOf(bot, turn, now);
      const id = typeof data.call_id === "string" ? data.call_id : "?";
      if (data.event === "tool_end" || data.event === "tool_withdrawn") t.tools.delete(id);
      else if (data.event === "tool_start" || data.event === "tool_executing") {
        t.tools.add(id);
        t.writing = false;
      }
      return;
    }
    case "turn_complete": {
      const turns = byBot.get(bot);
      turns?.delete(turn);
      if (!turns || turns.size === 0) {
        byBot.delete(bot);
        finished.add(bot);
      }
      return;
    }
  }
}

/** The mark the bot's live server turns ask for. `active` is the app's own
 *  "bot is working" signal (the bot rail's); idle clears any missed turn. */
export function liveTurnEmote(bot: string | null | undefined, active: boolean, now = Date.now()): EmoteKind | null {
  if (!bot) return null;
  if (!active) {
    byBot.delete(bot);
    finished.delete(bot);
    return null;
  }
  // Busy, but its turn started before this page heard it: thinking until the
  // next event says more.
  const turns = byBot.get(bot);
  if (!turns || turns.size === 0) return finished.has(bot) ? null : "thinking";
  let thinking = false;
  for (const [id, t] of turns) {
    if (now - t.at > STALE_MS) {
      turns.delete(id);
      continue;
    }
    if (t.tools.size > 0) return "working";
    if (!t.writing) thinking = true;
  }
  if (turns.size === 0) return finished.has(bot) ? null : "thinking";
  return thinking ? "thinking" : null;
}

export function __resetLivePhaseForTests(): void {
  byBot.clear();
  finished.clear();
}
