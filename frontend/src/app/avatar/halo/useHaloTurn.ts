import { useCallback, useState } from "react";

/**
 * Counts the bot switches seen on this page, so the halo is only loaded while
 * there is one to announce. A switch stays due until its halo has come and
 * gone: one cut short by another avatar or a graphics reset is shown again on
 * the new head.
 *
 * `ready` is whether her model is up. The bot she opens with isn't a switch,
 * nor is one that settles while the page first loads.
 */
export function useHaloTurn(slug: string | null, ready: boolean) {
  const [seen, setSeen] = useState<{ slug: string | null; turn: number }>({ slug: null, turn: 0 });
  const [doneTurn, setDoneTurn] = useState(0);
  if (slug && slug !== seen.slug && (ready || seen.slug)) {
    setSeen({ slug, turn: seen.slug ? seen.turn + 1 : 0 });
  }
  const done = useCallback((turn: number) => setDoneTurn(turn), []);
  /** The switch to announce, 0 when there is none. */
  return { turn: seen.turn === doneTurn ? 0 : seen.turn, done };
}
