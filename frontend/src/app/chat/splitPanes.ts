/**
 * Pure N-pane split logic (TASK-969). The chat split renders the URL (or
 * pinned) bot plus an ordered list of extra panes, laid out as columns or rows.
 * No React here so it can be unit tested.
 */
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

export type SplitOrientation = "columns" | "rows";

/** Hard ceiling; the real limit also depends on room (see maxPanesFor). */
export const MAX_PANES = 4;
/** Desktop-width cutoff for the workspace split, the reasoning overlay and
 *  autopilot; chat columns use SPLIT_COLUMNS_MIN_WIDTH instead. */
export const SPLIT_MIN_WIDTH = 1000;
/** Smallest usable pane, per orientation, in CSS px. */
export const MIN_PANE_PX: Record<SplitOrientation, number> = { columns: 360, rows: 220 };
/** Room the bot rail takes beside the chat panes. */
export const BOT_RAIL_RESERVE_PX = 64;
/** Side-by-side chat panes are offered once two minimum columns fit beside
 *  the bot rail (an unfolded Fold, TASK-2782), not only from desktop width. */
export const SPLIT_COLUMNS_MIN_WIDTH = 2 * MIN_PANE_PX.columns + BOT_RAIL_RESERVE_PX;

/** How many panes fit in `extentPx` (width for columns, height for rows). */
export function maxPanesFor(extentPx: number, orientation: SplitOrientation): number {
  if (!Number.isFinite(extentPx) || extentPx <= 0) return 1;
  return Math.max(1, Math.min(MAX_PANES, Math.floor(extentPx / MIN_PANE_PX[orientation])));
}

/** Side-by-side panes that fit a `widthPx` window; 1 means no columns. */
export function maxColumnPanes(widthPx: number): number {
  return widthPx >= SPLIT_COLUMNS_MIN_WIDTH ? maxPanesFor(widthPx, "columns") : 1;
}

/** A resizes-content keyboard must not remove the pane containing its input.
 * Keep the unshrunk height while composing; normal resizing resumes on blur. */
export function splitHeightAfterResize(previous: number, next: number, composing: boolean): number {
  return composing ? Math.max(previous, next) : next;
}

/**
 * Orientation actually used: stacked rows only while at least two rows fit,
 * otherwise columns, so a remembered "rows" choice can never collapse the
 * split (and its toggle) on a short window. `canSwitch` says whether the other
 * orientation would hold at least two panes, i.e. whether to offer the toggle.
 */
export function effectiveLayout(
  preferred: SplitOrientation,
  widthPx: number,
  heightPx: number,
): { orientation: SplitOrientation; maxPanes: number; canSwitch: boolean } {
  const cols = maxColumnPanes(widthPx);
  const rows = maxPanesFor(heightPx, "rows");
  const orientation: SplitOrientation = preferred === "rows" && rows < 2 && cols >= 2 ? "columns" : preferred;
  const other = orientation === "columns" ? rows : cols;
  return { orientation, maxPanes: orientation === "columns" ? cols : rows, canSwitch: other >= 2 };
}

/**
 * Bots to render, in order. The pinned bot (when valid) is always first; the
 * URL bot follows it (or leads, without a pin); extras fill the rest. Never the
 * same bot twice (one bot's streams must not be double-driven), invalid slugs
 * dropped, trimmed to `maxPanes`. When only one pane fits, keep the URL bot,
 * not a hidden pin. Width restrictions belong to effectiveLayout, so an
 * explicitly selected rows layout works in narrow windows too.
 */
export function resolvePanes(opts: {
  urlBot: string;
  pinnedBot: string | null;
  extraPanes: readonly string[];
  isValid: (slug: string) => boolean;
  maxPanes: number;
}): string[] {
  const { urlBot, pinnedBot, extraPanes, isValid, maxPanes } = opts;
  if (maxPanes < 2) return urlBot ? [urlBot] : [];
  const out: string[] = [];
  const add = (slug: string | null | undefined) => {
    if (slug && isValid(slug) && !out.includes(slug)) out.push(slug);
  };
  add(pinnedBot);
  add(urlBot);
  extraPanes.forEach(add);
  return out.slice(0, Math.max(1, maxPanes));
}

/** Which pane shows which bot, and the bot the URL named at the time. */
export interface PaneKeys { byBot: Readonly<Record<string, string>>; bots: string; urlBot: string; made: number }
export const NO_PANE_KEYS: PaneKeys = { byBot: {}, bots: "", urlBot: "", made: 0 };

/**
 * TASK-4056: a chat keeps its pane, and so its speech, for as long as it is on
 * screen, wherever that pane moves. Opening another chat reuses the pane of the
 * one it replaces, so that switch doesn't rebuild it either.
 */
export function assignPaneKeys(prev: PaneKeys, bots: readonly string[], urlBot: string): PaneKeys {
  if (prev.urlBot === urlBot && prev.bots === bots.join()) return prev;
  let made = prev.made;
  const left = bots.includes(prev.urlBot) ? undefined : prev.byBot[prev.urlBot];
  const byBot: Record<string, string> = {};
  for (const bot of bots) byBot[bot] = prev.byBot[bot] ?? (bot === urlBot && left ? left : `pane-${++made}`);
  return { byBot, bots: bots.join(), urlBot, made };
}

/** Add `slug` as an extra pane, or remove it when it is already one. */
export function toggleExtraPane(extras: readonly string[], slug: string): string[] {
  return extras.includes(slug) ? extras.filter((s) => s !== slug) : [...extras, slug];
}

/**
 * "Make this the main pane" from the bot rail: the URL moves to `slug` and the
 * split stays open. The previous main bot takes `slug`'s place (a swap), or is
 * appended when `slug` was not on screen yet, so nothing silently disappears.
 */
export function assignMain(extras: readonly string[], currentMain: string | null, slug: string): string[] {
  let next: string[];
  if (extras.includes(slug)) next = extras.map((s) => (s === slug ? currentMain ?? "" : s));
  else if (currentMain && currentMain !== slug) next = [currentMain, ...extras];
  else next = [...extras];
  return next.filter((s, i) => !!s && s !== slug && next.indexOf(s) === i);
}

export function equalSizes(n: number): number[] {
  return Array.from({ length: n }, () => 100 / n);
}

/** Validate a stored size array for `n` panes; fall back to equal sizes. */
export function normalizeSizes(raw: unknown, n: number): number[] {
  if (!Array.isArray(raw) || raw.length !== n) return equalSizes(n);
  const nums = raw.map(Number);
  if (nums.some((x) => !Number.isFinite(x) || x <= 0)) return equalSizes(n);
  const total = nums.reduce((a, b) => a + b, 0);
  return nums.map((x) => (x / total) * 100);
}

/**
 * Move divider `i` (between pane i and i+1) to `pct` of the container,
 * changing only those two panes and keeping each at least `minPct`.
 */
export function moveDivider(sizes: readonly number[], i: number, pct: number, minPct: number): number[] {
  if (i < 0 || i >= sizes.length - 1) return [...sizes];
  const before = sizes.slice(0, i).reduce((a, b) => a + b, 0);
  const pair = sizes[i]! + sizes[i + 1]!;
  const lo = before + Math.min(minPct, pair / 2);
  const hi = before + pair - Math.min(minPct, pair / 2);
  const at = Math.min(hi, Math.max(lo, pct));
  const next = [...sizes];
  next[i] = at - before;
  next[i + 1] = pair - next[i]!;
  return next;
}

/** Storage key for a layout's pane sizes (per orientation and pane count). */
export const sizesKey = (orientation: SplitOrientation, n: number) => `chat-split-sizes:${orientation}:${n}` as const;

/** Legacy 2-pane ratio key (the left pane's %), still used beside dashboard pages. */
export const LEGACY_RATIO_KEY = DEVICE_PREF_KEYS.chatSplitRatio;

/** Sizes for a 2-column split derived from the legacy left-pane ratio. */
export function sizesFromLegacyRatio(raw: string | null): number[] | null {
  const n = raw == null ? NaN : parseFloat(raw);
  if (!Number.isFinite(n) || n <= 0 || n >= 100) return null;
  return [n, 100 - n];
}

/** Persisted store migration: v0 held one `rightBot`; v1 holds `extraPanes`. */
export function migrateSplitState(persisted: unknown, version: number): Record<string, unknown> {
  const s = (persisted && typeof persisted === "object" ? persisted : {}) as Record<string, unknown>;
  if (version < 1) {
    const right = typeof s.rightBot === "string" && s.rightBot ? [s.rightBot] : [];
    const { rightBot: _drop, ...rest } = s;
    void _drop;
    return { ...rest, extraPanes: right, orientation: "columns" };
  }
  return s;
}
