/**
 * Pure sequence algorithms for the composer action-tile grid order.
 *
 * The persisted order is a SEQUENCE OF CELLS, not just a list: real tile keys
 * plus GAP tokens (empty cells that hold their place), so tiles can occupy
 * specific grid positions — "Refresh DB in the bottom-right corner" — even
 * when a row isn't full (iOS/Android home-screen model).
 *
 * Drop semantics (each is a distinct verb, by design):
 *  - onto a real tile   → insertion move; the list compacts (moveTile)
 *  - onto a gap cell    → placement; the tile takes that exact cell and
 *                         leaves a gap behind where it was (dropOnGap)
 *  - onto a trailing pad → placement at that cell; origin compacts and gaps
 *                         are minted to reach the target cell (dropOnPad)
 *
 * Trailing gaps are always pruned — the trailing pad cells represent them.
 *
 * No React/dnd-kit imports here: everything is pure and unit-tested in
 * order.test.ts (run: npx -y tsx --test src/app/chat/action-tiles/order.test.ts).
 */
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/** Preferences key (persisted via usePreference — per-user, server-side). */
export const TILE_ORDER_KEY = ACCOUNT_PREF_KEYS.chatTileOrder;

/** Persisted empty-cell token — may appear multiple times in a sequence. */
export const GAP = "__gap__";

export function pruneTrailingGaps(seq: readonly string[]): string[] {
  const out = [...seq];
  while (out.length && out[out.length - 1] === GAP) out.pop();
  return out;
}

/**
 * Merge a saved sequence with the current default key list: saved order first
 * (unknown keys dropped, gaps kept); each new key is inserted after its
 * nearest default-order predecessor in that sequence (at the start if it has
 * none). Tolerates malformed saved values (non-arrays, junk entries).
 */
export function mergeTileOrder(saved: unknown, defaults: readonly string[]): string[] {
  const savedArr = Array.isArray(saved) ? saved.filter((k): k is string => typeof k === "string") : [];
  const known = new Set(defaults);
  const kept = savedArr.filter((k) => k === GAP || known.has(k));
  const out = [...kept];
  const placed = new Set(kept);
  // A new key goes right after its nearest default-order predecessor the
  // user already has (TASK-3128), so new tiles don't land after Settings.
  defaults.forEach((k, i) => {
    if (placed.has(k)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const idx = out.indexOf(defaults[j]);
      if (idx >= 0) { at = idx + 1; break; }
    }
    out.splice(at, 0, k);
    placed.add(k);
  });
  return pruneTrailingGaps(out);
}

/** Insertion move: remove `key` and re-insert before the cell holding `overKey`. */
export function moveTile(seq: readonly string[], key: string, overKey: string): string[] {
  const from = seq.indexOf(key);
  const to = seq.indexOf(overKey);
  if (from < 0 || to < 0 || from === to) return [...seq];
  const next = [...seq];
  next.splice(from, 1);
  next.splice(to, 0, key);
  return pruneTrailingGaps(next);
}

/**
 * Placement onto an existing gap cell: the tile takes that exact cell and its
 * old cell becomes a gap. Index-stable (no removal shift), so forward and
 * backward drops behave identically — the naive remove-then-reinsert version
 * collapsed forward drops into a visual no-op ([A, gap, B] + A→gap stayed
 * [A, B] instead of becoming [gap, A, B]).
 */
export function dropOnGap(seq: readonly string[], key: string, gapIndex: number): string[] {
  const from = seq.indexOf(key);
  if (from < 0 || gapIndex === from) return [...seq];
  if (seq[gapIndex] !== GAP) return moveTile(seq, key, seq[gapIndex]); // stale index → insertion
  const next = [...seq];
  next[gapIndex] = key;
  next[from] = GAP;
  return pruneTrailingGaps(next);
}

/**
 * Placement onto trailing pad `padIndex` (0-based cell after the sequence
 * end): origin compacts, gaps are minted so the tile lands AT that cell as
 * the user saw it pre-drop (pad p's cell = seq.length + p).
 */
export function dropOnPad(seq: readonly string[], key: string, padIndex: number): string[] {
  const from = seq.indexOf(key);
  if (from < 0) return [...seq];
  const targetCell = seq.length + padIndex;
  const next = [...seq];
  next.splice(from, 1);
  while (next.length < targetCell) next.push(GAP);
  next.push(key);
  return pruneTrailingGaps(next);
}

/**
 * Re-insert currently-hidden tile keys (e.g. agent-prefix on a chat bot) into
 * a newly arranged visible sequence, at (clamped) the index each held in the
 * previous full sequence — so switching bots never loses a hidden tile's slot.
 */
export function withHiddenRestored(
  fullOrder: readonly string[],
  visible: ReadonlySet<string>,
  newSeq: readonly string[],
): string[] {
  const seq = [...newSeq];
  fullOrder.forEach((k, i) => {
    if (k !== GAP && !visible.has(k)) seq.splice(Math.min(i, seq.length), 0, k);
  });
  return pruneTrailingGaps(seq);
}
