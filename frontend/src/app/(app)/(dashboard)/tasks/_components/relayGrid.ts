/**
 * Relay grid shape and card order (TASK-1539).
 *
 * The wall is an explicit Columns × Rows grid: its capacity is cols × rows,
 * so 5 × 2 shows ten bots, never nine in ten cells. The old single "Show N"
 * count is migrated once to the shape it used to produce on a wide wall.
 *
 * Cards are chosen as: status/time filters → selected sort → capacity.
 */

export interface RelayGridDims {
  cols: number;
  rows: number;
}

/** Readable bounds: past six columns or four rows a card can't hold a reply. */
export const RELAY_GRID_LIMITS = { cols: { min: 1, max: 6 }, rows: { min: 1, max: 4 } } as const;
export const DEFAULT_RELAY_GRID: RelayGridDims = { cols: 3, rows: 2 };

/** Narrowest card the wall keeps before it drops a column (px). */
export const RELAY_CARD_MIN_WIDTH = 280;
/**
 * Shortest a wide-wall row gets before the wall scrolls (px): a card with a
 * prompt, its activity line and four "working on" rows fits without overlap.
 */
export const RELAY_ROW_MIN_HEIGHT = 300;
/** Cards a phone shows: one column, two stacked. */
export const RELAY_PHONE_CARDS = 2;

const clampInt = (n: unknown, min: number, max: number, fallback: number) => {
  const v = typeof n === "number" ? n : typeof n === "string" ? Number(n) : NaN;
  return Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : fallback;
};

export function clampRelayGrid(dims: Partial<Record<keyof RelayGridDims, unknown>> | null | undefined): RelayGridDims {
  const { cols, rows } = RELAY_GRID_LIMITS;
  return {
    cols: clampInt(dims?.cols, cols.min, cols.max, DEFAULT_RELAY_GRID.cols),
    rows: clampInt(dims?.rows, rows.min, rows.max, DEFAULT_RELAY_GRID.rows),
  };
}

export const relayGridCapacity = (dims: RelayGridDims) => dims.cols * dims.rows;

/** The wide-wall aspect the old count picker laid its cards out against. */
const LEGACY_WALL_ASPECT = 2;

/**
 * The shape the old "Show N" picker produced on a wide wall, as explicit
 * dims. Its auto-shape could leave cells empty (Show 9 → 5 × 2), and those
 * cells now hold a bot, so Show 9 becomes 5 × 2 = 10.
 */
export function relayGridFromLegacyCount(count: number): RelayGridDims {
  const n = clampInt(count, 1, 24, relayGridCapacity(DEFAULT_RELAY_GRID));
  if (n <= 1) return clampRelayGrid({ cols: 1, rows: 1 });
  const idealCols = Math.sqrt(n * LEGACY_WALL_ASPECT);
  const { cols, rows } = RELAY_GRID_LIMITS;
  // Only shapes inside the limits, so a migrated count never loses a slot to clamping.
  let best: RelayGridDims & { score: number } = { cols: cols.max, rows: rows.max, score: Infinity };
  for (let c = cols.min; c <= Math.min(n, cols.max); c++) {
    const r = Math.ceil(n / c);
    if (r > rows.max) continue;
    const score = Math.abs(c - idealCols) + (c * r - n) * 0.35;
    if (score < best.score) best = { cols: c, rows: r, score };
  }
  return clampRelayGrid(best);
}

/** Parse a saved dims value; null when it isn't one. */
export function readRelayGrid(raw: string | null): RelayGridDims | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object") return null;
    const { cols, rows } = v as Record<string, unknown>;
    if (typeof cols !== "number" || typeof rows !== "number") return null;
    return clampRelayGrid({ cols, rows });
  } catch {
    return null;
  }
}

/**
 * Saved dims, else the migrated legacy count, else the default. `migrated`
 * says the caller should save the result under the new key.
 */
export function loadRelayGrid(savedDims: string | null, legacyCount: string | null): { dims: RelayGridDims; migrated: boolean } {
  const saved = readRelayGrid(savedDims);
  if (saved) return { dims: saved, migrated: false };
  const count = legacyCount === null ? NaN : parseInt(legacyCount, 10);
  if (Number.isFinite(count) && count >= 1) return { dims: relayGridFromLegacyCount(count), migrated: true };
  return { dims: DEFAULT_RELAY_GRID, migrated: false };
}

/**
 * The shape actually drawn. A phone shows two cards in one column. A wide
 * wall keeps the chosen capacity but drops columns the box can't fit at a
 * readable width, adding rows so no chosen slot is lost. Those rows keep the
 * height the chosen shape gives a row (`rowMinPx`) and the wall scrolls,
 * rather than squeezing every card. A wall too short for the chosen rows
 * keeps every row at RELAY_ROW_MIN_HEIGHT and scrolls too.
 */
export function relayGridLayout(
  dims: RelayGridDims,
  opts: { isWide: boolean; width: number; height: number; gap: number },
): { cols: number; rows: number; capacity: number; rowMinPx: number } {
  if (!opts.isWide) return { cols: 1, rows: RELAY_PHONE_CARDS, capacity: RELAY_PHONE_CARDS, rowMinPx: 0 };
  const capacity = relayGridCapacity(dims);
  const fit = opts.width > 0 ? Math.max(1, Math.floor((opts.width + opts.gap) / (RELAY_CARD_MIN_WIDTH + opts.gap))) : dims.cols;
  const cols = Math.min(dims.cols, fit);
  if (cols === dims.cols) return { cols, rows: dims.rows, capacity, rowMinPx: RELAY_ROW_MIN_HEIGHT };
  const chosenRow = opts.height > 0 ? (opts.height - (dims.rows - 1) * opts.gap) / dims.rows : 0;
  return { cols, rows: Math.ceil(capacity / cols), capacity, rowMinPx: Math.max(RELAY_ROW_MIN_HEIGHT, Math.floor(chosenRow)) };
}

// ── Sort ──

export type RelaySort = "botbar" | "modified";
export const DEFAULT_RELAY_SORT: RelaySort = "modified";
export const RELAY_SORT_OPTIONS: { value: RelaySort; label: string; hint: string }[] = [
  { value: "botbar", label: "Bot bar order", hint: "The order of your bot bar" },
  { value: "modified", label: "Modified", hint: "Latest turn first" },
];

export function readRelaySort(raw: string | null): RelaySort {
  return raw === "botbar" || raw === "modified" ? raw : DEFAULT_RELAY_SORT;
}

interface SortableEntry {
  botId: string;
  timestamp: number;
}

const byModified = (a: SortableEntry, b: SortableEntry) => b.timestamp - a.timestamp || a.botId.localeCompare(b.botId);

/**
 * Order the relay's bot cards. Modified: latest turn first, slug breaks ties.
 * Bot bar order: `barOrder` is the bot bar's slugs (the saved order applied
 * to the bot list, as the bar draws it); a bot missing from it follows the
 * listed ones, by Modified. Never drops an entry.
 */
export function sortRelayEntries<T extends SortableEntry>(entries: readonly T[], sort: RelaySort, barOrder: readonly string[]): T[] {
  if (sort === "modified") return [...entries].sort(byModified);
  const rank = new Map(barOrder.map((slug, i) => [slug, i]));
  return [...entries].sort((a, b) => {
    const ra = rank.get(a.botId) ?? Infinity;
    const rb = rank.get(b.botId) ?? Infinity;
    return ra === rb ? byModified(a, b) : ra - rb;
  });
}
