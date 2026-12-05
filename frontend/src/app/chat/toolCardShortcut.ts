import { useEffect } from "react";
import { usePreference } from "@/lib/preferences";
import { DEFAULT_TOOL_CARD_DENSITY, TOOL_CARD_DENSITY_KEY, TOOL_CARD_DENSITY_OPTIONS, type ToolCardDensity } from "./toolCardDensity";

/** TASK-2784: desktop shortcut that cycles the tool card view (Min → Med → Full). */
export const TOOL_CARD_SHORTCUT_LABEL = "Alt+Shift+T";

export function nextToolCardDensity(current: ToolCardDensity): ToolCardDensity {
  const values = TOOL_CARD_DENSITY_OPTIONS.map((o) => o.value);
  return values[(values.indexOf(current) + 1) % values.length];
}

/** True for Alt+Shift+T without Ctrl/Meta. `code` keeps it layout-independent (macOS Option changes `key`). */
export function isToolCardShortcut(e: Pick<KeyboardEvent, "altKey" | "shiftKey" | "ctrlKey" | "metaKey" | "code" | "repeat">): boolean {
  return e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.repeat && e.code === "KeyT";
}

/** Listens on the window while the composer is mounted, whether or not the menu is open. */
export function useToolCardShortcut(): void {
  const [density, setDensity] = usePreference<ToolCardDensity>(TOOL_CARD_DENSITY_KEY, DEFAULT_TOOL_CARD_DENSITY);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isToolCardShortcut(e)) return;
      e.preventDefault();
      setDensity(nextToolCardDensity(density));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [density, setDensity]);
}
