import type { ReactNode } from "react";
import { BOT_EDITOR_TABS, type BotEditorTab } from "../_lib/editorTabs";

/** The editor's views live in the page header row (TASK-2168); their one panel is this id base. */
export const BOT_EDITOR_VIEWS_ID = "bot-editor";

export const botEditorViewOptions = BOT_EDITOR_TABS.map((tab) => ({ value: tab.id, label: tab.label }));

export const botEditorSectionId = (tab: BotEditorTab) => `bot-editor-section-${tab}`;

/**
 * One view's content inside the shared view panel. It stays mounted while
 * another view is shown, so local state in its children (unsaved item
 * editors, open pickers) survives switching.
 */
export function BotEditorTabPanel({ tab, active, children }: { tab: BotEditorTab; active: BotEditorTab; children: ReactNode }) {
  return (
    <div id={botEditorSectionId(tab)} hidden={tab !== active} className="min-w-0 space-y-3">
      {children}
    </div>
  );
}
