"use client";

import { createContext, useContext } from "react";
import { useAppStore } from "@/lib/useAppStore";

/**
 * The bot whose chat a subtree renders in. Each ChatUI pane provides its own
 * (split and workspace-pinned panes show a bot other than the global
 * selection), so per-pane reads never follow the global `selectedBot`.
 */
export const ChatPaneBotContext = createContext<string | null>(null);

/**
 * Owner of the persisted records a chat pane shows (tool-call results are
 * read under this bot). The enclosing pane's bot; the global selection only
 * outside any chat pane.
 */
export function useChatPaneBot(): string | null {
  return chatPaneOwner(useContext(ChatPaneBotContext), useAppStore((state) => state.selectedBot));
}

/** The pane's bot wins; the global selection only fills in outside a pane. */
export function chatPaneOwner(paneBot: string | null, selectedBot: string | null | undefined): string | null {
  return paneBot || selectedBot || null;
}
