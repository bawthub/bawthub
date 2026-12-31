/**
 * Home's sections: which are on (TASK-3335), the order, width and column the
 * person gave them (TASK-4712) and the size of the app tiles (TASK-4857). All are
 * saved per user on the server, so every device agrees. Until someone edits Home there is no saved layout, and it keeps its
 * built-in arrangement.
 */
import { useCallback, useMemo } from "react";
import { usePreferences } from "./preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

export type HomeWidgetId = "bots" | "needsYou" | "comingUp" | "lookAt" | "tiles" | "taskActivity" | "quotas";

export interface HomeWidget {
  id: HomeWidgetId;
  label: string;
  defaultOn: boolean;
  /** Its width before anyone picks one. */
  half: boolean;
  /** The column a Half has on the built-in wide Home. */
  side?: Side;
  /** Home can't do without it, so it has no Hide. */
  fixed?: boolean;
}

export type Side = "left" | "right";
export type Sides<Id extends string = HomeWidgetId> = Partial<Record<Id, Side>>;

/** In the order of a narrow Home. */
export const HOME_WIDGETS: readonly HomeWidget[] = [
  { id: "bots", label: "Bots", defaultOn: true, half: false },
  { id: "needsYou", label: "Needs you", defaultOn: true, half: true, side: "right" },
  { id: "comingUp", label: "Coming up", defaultOn: true, half: true, side: "right" },
  { id: "lookAt", label: "Look at", defaultOn: true, half: true, side: "left" },
  { id: "tiles", label: "App tiles", defaultOn: true, half: false, fixed: true },
  { id: "taskActivity", label: "Task activity", defaultOn: false, half: true, side: "left" },
  { id: "quotas", label: "Limits", defaultOn: true, half: true, side: "right" },
];

const WIDE_ORDER: readonly HomeWidgetId[] = ["bots", "tiles", "lookAt", "needsYou", "comingUp", "taskActivity", "quotas"];

export const homeWidget = (id: HomeWidgetId): HomeWidget => HOME_WIDGETS.find((widget) => widget.id === id)!;

type Overrides = Partial<Record<HomeWidgetId, boolean>>;

export function widgetOn(overrides: Overrides, id: HomeWidgetId): boolean {
  const { fixed, defaultOn } = homeWidget(id);
  const saved = overrides[id];
  return fixed || (typeof saved === "boolean" ? saved : defaultOn);
}

export interface HomeLayout {
  /** Every section, hidden ones too, so one that is added back returns to its place. */
  order: HomeWidgetId[];
  half: HomeWidgetId[];
  /** The column each Half stands in on a wide screen; `fillSides` picks one for any without. */
  side: Sides;
}

/** What editing starts from: the built-in arrangement as this screen shows it. */
export function startingLayout(wide: boolean, isOn: (id: HomeWidgetId) => boolean): HomeLayout {
  const halves = HOME_WIDGETS.filter((widget) => widget.half);
  // With one built-in column empty, the sections are dealt out afresh instead.
  const both = new Set(halves.filter(({ id }) => isOn(id)).map(({ side }) => side)).size === 2;
  return {
    order: wide ? [...WIDE_ORDER] : HOME_WIDGETS.map((widget) => widget.id),
    half: halves.map((widget) => widget.id),
    side: wide && both ? Object.fromEntries(halves.map(({ id, side }) => [id, side])) : {},
  };
}

/** The saved layout with every section in it once, or null when Home was never edited. */
export function readLayout(saved: unknown): HomeLayout | null {
  const { order: savedOrder, half: savedHalf, side: savedSide } = (saved ?? {}) as { order?: unknown; half?: unknown; side?: Record<string, unknown> | null };
  if (!Array.isArray(savedOrder)) return null;
  const known = new Set<unknown>(HOME_WIDGETS.map((widget) => widget.id));
  const order = [...new Set<HomeWidgetId>(savedOrder.filter((id) => known.has(id)))];
  if (!order.length) return null;
  const half = new Set<HomeWidgetId>(Array.isArray(savedHalf) ? savedHalf.filter((id) => known.has(id)) : []);
  // A section this layout has never seen goes after its usual neighbor.
  HOME_WIDGETS.forEach((widget, index) => {
    if (order.includes(widget.id)) return;
    order.splice(index ? order.indexOf(HOME_WIDGETS[index - 1].id) + 1 : 0, 0, widget.id);
    if (widget.half) half.add(widget.id);
  });
  const side: Sides = {};
  for (const id of order) {
    const value = savedSide?.[id];
    if (value === "left" || value === "right") side[id] = value;
  }
  return { order, half: order.filter((id) => half.has(id)), side };
}

/** How the app tiles are drawn, the same at every width. */
export type HomeTileSize = "compact" | "full";

/** Which sections are on and how they are laid out, with setters that save. */
export function useHomeWidgets() {
  const { get, set, setEntry, remove } = usePreferences();
  const saved = get<unknown>(ACCOUNT_PREF_KEYS.homeLayout, null);
  const layout = useMemo(() => readLayout(saved), [saved]);
  const overrides = get<Overrides | null>(ACCOUNT_PREF_KEYS.homeWidgets, null);
  const isOn = useCallback((id: HomeWidgetId) => widgetOn(overrides ?? {}, id), [overrides]);
  const setOn = useCallback((id: HomeWidgetId, on: boolean) => setEntry(ACCOUNT_PREF_KEYS.homeWidgets, id, on), [setEntry]);
  const setLayout = useCallback((next: HomeLayout) => set(ACCOUNT_PREF_KEYS.homeLayout, next), [set]);
  const tileSize: HomeTileSize = get<unknown>(ACCOUNT_PREF_KEYS.homeTileSize, null) === "full" ? "full" : "compact";
  const setTileSize = useCallback((size: HomeTileSize) => set(ACCOUNT_PREF_KEYS.homeTileSize, size), [set]);
  /** Back to the built-in order, widths, tile size and sections. */
  const reset = useCallback(() => {
    remove(ACCOUNT_PREF_KEYS.homeLayout);
    remove(ACCOUNT_PREF_KEYS.homeTileSize);
    for (const { id } of HOME_WIDGETS) if (typeof overrides?.[id] === "boolean") setEntry(ACCOUNT_PREF_KEYS.homeWidgets, id, null);
  }, [remove, overrides, setEntry]);
  return { layout, isOn, setOn, setLayout, tileSize, setTileSize, reset };
}
