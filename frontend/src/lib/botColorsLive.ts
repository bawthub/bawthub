/**
 * TASK-3183: the bot-color palette, patched from `bot_colors_changed` frames
 * (the whole list, as GET /api/bot-colors returns it). `at` and the read's
 * `asOf` share the BawtHub server's clock; an older replay changes nothing.
 */
import type { BotColorRecord } from "@/lib/botColorUtils";

export const BOT_COLORS_CHANGED_WINDOW_EVENT = "app:bot-colors-changed";

export interface BotColorsChangedEvent {
  at: number;
  colors: BotColorRecord[];
}

export function parseBotColorsChanged(detail: unknown): BotColorsChangedEvent | null {
  const raw = detail as { _type?: unknown; at?: unknown; colors?: unknown } | null;
  if (!raw || raw._type !== "bot_colors_changed" || typeof raw.at !== "number" || !Array.isArray(raw.colors)) return null;
  return { at: raw.at, colors: raw.colors as BotColorRecord[] };
}

/** Newest server time this window's palette reflects (read or event). */
let paletteAt = 0;
/** The palette of the newest accepted event, for a read it outdates. */
let eventPalette: { at: number; colors: BotColorRecord[] } | null = null;

/**
 * The palette a completed read should cache (codex r1 blocker 2): an event
 * accepted while the read was in flight is newer and wins over its snapshot.
 */
export function resolvePaletteRead(asOf: unknown, colors: BotColorRecord[]): BotColorRecord[] {
  if (typeof asOf !== "number") return colors;
  if (eventPalette && eventPalette.at > asOf) return eventPalette.colors;
  if (asOf > paletteAt) paletteAt = asOf;
  return colors;
}

/** The palette to cache for `event`, or null when it is older than what we hold. */
export function acceptPaletteEvent(event: BotColorsChangedEvent): BotColorRecord[] | null {
  if (event.at < paletteAt) return null;
  paletteAt = event.at;
  eventPalette = { at: event.at, colors: event.colors };
  return event.colors;
}

/** Tests only. */
export function resetPaletteClock(): void {
  paletteAt = 0;
  eventPalette = null;
}
