import { useState } from "react";
import { replaceEqualDeep } from "@tanstack/react-query";

/**
 * A list's rows while the bell is open, so nothing moves under a finger
 * (TASK-5000): a row that goes away keeps its place and a new one waits, until
 * the bell closes. Rows still in the list show their current content.
 * `ready` starts the hold; `showNew` lets a new row in at the top at once.
 */
export function useSteadyRows<T>(live: readonly T[], { open, ready, idOf, showNew = false }: {
  open: boolean;
  ready: boolean;
  idOf: (row: T) => string;
  showNew?: boolean;
}) {
  const [held, setHeld] = useState<readonly T[] | null>(null);
  let next: readonly T[] | null = null;
  if (open && held) {
    const current = new Map(live.map((row) => [idOf(row), row]));
    const known = new Set(held.map(idOf));
    const added = showNew ? live.filter((row) => !known.has(idOf(row))) : [];
    next = replaceEqualDeep(held, [...added, ...held.map((row) => current.get(idOf(row)) ?? row)]);
  } else if (open && ready) {
    next = live;
  }
  if (next !== held) setHeld(next);
  /** Takes rows out now, when the person removes them. */
  const remove = (rows: readonly T[]) => {
    const gone = new Set(rows.map(idOf));
    setHeld((kept) => kept?.filter((row) => !gone.has(idOf(row))) ?? null);
  };
  return { rows: next ?? live, remove };
}
