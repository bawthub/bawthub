/**
 * TASK-3497: which bots this window shows right now, by mount ownership.
 *
 * Every chat surface (chat pane, split/pinned pane, avatar/voice route, the
 * call bot) registers itself with its own owner id while mounted; its cleanup
 * removes only that entry. A bot is in focus while at least one owner holds
 * it, so closing one of two panes on the same bot keeps it focused and
 * switching a pane A→B drops A. Lite mode streams transcripts only for the
 * focus set.
 */
import { useEffect, useId } from "react";

const owners = new Map<string, Set<string>>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

/** Hold `bot` in focus for `ownerId` until the returned release runs. */
export function registerFocusSurface(ownerId: string, bot: string | null | undefined): () => void {
  if (!bot) return () => {};
  let set = owners.get(bot);
  if (!set) owners.set(bot, (set = new Set()));
  const added = !set.has(ownerId);
  set.add(ownerId);
  if (added && set.size === 1) emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = owners.get(bot);
    if (!current) return;
    current.delete(ownerId);
    if (current.size === 0) {
      owners.delete(bot);
      emit();
    }
  };
}

/** Bots with at least one mounted owner, sorted for stable URLs. */
export function getFocusSet(): string[] {
  return [...owners.keys()].sort();
}

export function isFocused(bot: string | null | undefined): boolean {
  return !!bot && owners.has(bot);
}

/** Called when a bot enters or leaves the focus set. */
export function subscribeFocus(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** React surfaces: hold `bot` in focus while mounted. */
export function useFocusSurface(bot: string | null | undefined): void {
  const ownerId = useId();
  useEffect(() => registerFocusSurface(ownerId, bot), [ownerId, bot]);
}

export function __resetFocusRegistryForTests(): void {
  owners.clear();
  listeners.clear();
}
