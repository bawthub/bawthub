/**
 * Cycle through active bots' chats (TASK-2928). "Active" means a bot with a
 * live turn or an unread reply. The bot bar registers the handler because it
 * owns the bar order, activity state and canonical bot navigation.
 */

export type BotCycleDirection = 1 | -1;

/**
 * The next active bot after `current` in bar order, wrapping at the ends.
 * `ordered` is the full bar order so a current bot that isn't active still
 * has a position to step from. Returns null when no other bot is active.
 */
export function nextActiveBot(
  ordered: readonly string[],
  isActive: (slug: string) => boolean,
  current: string | null,
  direction: BotCycleDirection,
): string | null {
  const count = ordered.length;
  if (count === 0) return null;
  const start = current ? ordered.indexOf(current) : -1;
  for (let step = 1; step <= count; step += 1) {
    const index = start === -1
      ? (direction === 1 ? step - 1 : count - step)
      : (((start + direction * step) % count) + count) % count;
    const slug = ordered[index];
    if (slug !== current && isActive(slug)) return slug;
  }
  return null;
}

/** Opens the bot and returns it; null when no other bot is active. */
type BotCycleHandler = (direction: BotCycleDirection) => string | null;

let handler: BotCycleHandler | null = null;

/** Register the bot bar's cycle handler; returns the unregister function. */
export function setBotCycleHandler(next: BotCycleHandler): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}

export function cycleActiveBot(direction: BotCycleDirection): string | null {
  return handler?.(direction) ?? null;
}
