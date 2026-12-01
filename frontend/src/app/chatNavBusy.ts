/**
 * Chat nav "bots mid-turn" state (TASK-1355).
 *
 * The busy treatment is deliberately static (`data-busy` styles in
 * globals.css). The pill sits inside the blurred top-nav capsule, so any
 * infinite animation on it (scale or opacity alike) repaints that
 * backdrop-filter surface every frame: measured ~30% of a core in headless
 * Chromium versus ~1% static.
 */

export interface ChatNavBusyState {
  busy: boolean;
  /** Badge text for screen readers and tooltips, e.g. "2 bots in turn". */
  countLabel: string;
  /** Accessible name for the whole link, so the count isn't hidden behind it. */
  linkLabel: string;
}

export function chatNavBusyState(label: string, activeBotCount: number): ChatNavBusyState {
  const count = Math.max(0, Math.floor(activeBotCount));
  const countLabel = `${count} bot${count === 1 ? "" : "s"} in turn`;
  return {
    busy: count > 0,
    countLabel,
    linkLabel: count > 0 ? `${label}, ${countLabel}` : label,
  };
}

/** The bot whose chat `pathname` shows (`/chat/<slug>[/…]`), or null off chat. */
function chatPathBot(pathname: string): string | null {
  const match = /^\/chat\/([^/]+)/.exec(pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/**
 * Where a Chat nav click should jump instead of following its plain link.
 *
 * Arriving at Chat from any other page returns to the chat you left (the plain
 * link resolves to the selected bot), so this returns null there. Only a click
 * while already in a bot's chat jumps: to the next busy bot after the open one
 * in rail order, wrapping, so repeated clicks visit every bot mid-turn. Null
 * when no other bot is busy.
 */
export function chatNavJumpTarget(
  pathname: string,
  orderedSlugs: readonly string[],
  busySlugs: ReadonlySet<string>,
): string | null {
  const current = chatPathBot(pathname);
  if (current === null) return null;
  const start = orderedSlugs.indexOf(current);
  for (let step = 1; step <= orderedSlugs.length; step++) {
    const slug = orderedSlugs[(start + step) % orderedSlugs.length];
    if (slug !== current && busySlugs.has(slug)) return slug;
  }
  return null;
}
