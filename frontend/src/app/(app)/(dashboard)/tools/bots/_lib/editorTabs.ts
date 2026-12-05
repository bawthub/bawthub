/** Bot editor tabs. The active tab lives in `?tab=` so a reload stays on it. */
export const BOT_EDITOR_TABS = [
  { id: "profile", label: "Profile" },
  { id: "context", label: "Context" },
  { id: "model", label: "Model" },
] as const;

export type BotEditorTab = (typeof BOT_EDITOR_TABS)[number]["id"];

export const DEFAULT_BOT_EDITOR_TAB: BotEditorTab = "profile";

/** Retired tabs (TASK-2800) open the tab that now holds their sections. */
const LEGACY_TABS: Record<string, BotEditorTab> = {
  prompt: "profile",
  skills: "context",
  advanced: "context",
};

/** `?tab=` wins; without it, a legacy `#skills` deep link opens Context, where Skills now lives. */
export function parseBotEditorTab(value: string | null | undefined, hash = ""): BotEditorTab {
  if (BOT_EDITOR_TABS.some((tab) => tab.id === value)) return value as BotEditorTab;
  if (value && LEGACY_TABS[value]) return LEGACY_TABS[value];
  if (!value && hash === "#skills") return "context";
  return DEFAULT_BOT_EDITOR_TAB;
}

/** The current query string with `tab` set; the default tab drops the param. Other params are kept. */
export function searchWithTab(search: URLSearchParams, tab: BotEditorTab): string {
  const next = new URLSearchParams(search);
  if (tab === DEFAULT_BOT_EDITOR_TAB) next.delete("tab");
  else next.set("tab", tab);
  const text = next.toString();
  return text ? `?${text}` : "";
}
