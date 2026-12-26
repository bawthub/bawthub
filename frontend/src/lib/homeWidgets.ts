/**
 * TASK-3335: homepage sections the user can switch on and off. Plain on/off
 * per section, saved server-side as one per-user preference map so every
 * device agrees. No reordering or resizing.
 */
import { useCallback } from "react";
import { usePreferences } from "./preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

export const HOME_WIDGETS_PREF_KEY = ACCOUNT_PREF_KEYS.homeWidgets;

export type HomeWidgetId = "bots" | "needsYou" | "comingUp" | "lookAt" | "taskActivity" | "quotas";

export interface HomeWidget {
  id: HomeWidgetId;
  label: string;
  /** One plain line for the on/off control. */
  description: string;
  defaultOn: boolean;
}

export const HOME_WIDGETS: readonly HomeWidget[] = [
  { id: "bots", label: "Bots", description: "Every bot, and which are working", defaultOn: true },
  { id: "needsYou", label: "Needs you", description: "Approvals, questions and problems", defaultOn: true },
  { id: "comingUp", label: "Coming up", description: "Your reminders and reports", defaultOn: true },
  { id: "lookAt", label: "Look at", description: "Up to 4 things worth a look", defaultOn: true },
  { id: "taskActivity", label: "Task activity", description: "Recently changed cards", defaultOn: false },
  { id: "quotas", label: "Quotas", description: "Subscription usage", defaultOn: true },
];

type Overrides = Partial<Record<HomeWidgetId, boolean>>;

export function widgetOn(overrides: Overrides, id: HomeWidgetId): boolean {
  const saved = overrides[id];
  return typeof saved === "boolean" ? saved : HOME_WIDGETS.find((w) => w.id === id)?.defaultOn ?? true;
}

/** Which widgets are on, and a setter that saves one entry. */
export function useHomeWidgets(): { isOn: (id: HomeWidgetId) => boolean; setOn: (id: HomeWidgetId, on: boolean) => void } {
  const { get, setEntry } = usePreferences();
  const overrides = get<Overrides>(HOME_WIDGETS_PREF_KEY, {});
  const isOn = useCallback((id: HomeWidgetId) => widgetOn(overrides ?? {}, id), [overrides]);
  const setOn = useCallback((id: HomeWidgetId, on: boolean) => setEntry(HOME_WIDGETS_PREF_KEY, id, on), [setEntry]);
  return { isOn, setOn };
}
