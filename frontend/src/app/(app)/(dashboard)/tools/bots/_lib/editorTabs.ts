/** Bot editor tabs. The active tab lives in `?tab=` so a reload stays on it. */
export const BOT_EDITOR_TABS = [
  { id: "profile", label: "Profile" },
  { id: "model", label: "Model & runtime" },
  { id: "prompt", label: "Prompt" },
  { id: "context", label: "Context & memory" },
  { id: "skills", label: "Skills" },
  { id: "advanced", label: "Advanced" },
] as const;

export type BotEditorTab = (typeof BOT_EDITOR_TABS)[number]["id"];

export const DEFAULT_BOT_EDITOR_TAB: BotEditorTab = "profile";

/** `?tab=` wins; without it, a legacy `#skills` deep link opens the Skills tab. */
export function parseBotEditorTab(value: string | null | undefined, hash = ""): BotEditorTab {
  if (BOT_EDITOR_TABS.some((tab) => tab.id === value)) return value as BotEditorTab;
  if (!value && hash === "#skills") return "skills";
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
