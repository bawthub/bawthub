import { chatRouteBot } from "@/lib/botRoute";
import type { ChatActionContext } from "@/lib/appActionTypes";

/**
 * The chats on screen, so an action started outside one (a shortcut, Search,
 * the bot bar) knows which chat to act on (TASK-4896). Each composer
 * registers itself; nothing here is state to render from.
 */
export interface ChatPane {
  /** Its composer; null until it has painted. */
  element: () => HTMLElement | null;
  /** The chat as it is now. */
  context: () => ChatActionContext;
}

const panes: ChatPane[] = [];
let lastFocused: ChatPane | null = null;

export function registerChatPane(pane: ChatPane): () => void {
  panes.push(pane);
  return () => {
    panes.splice(panes.indexOf(pane), 1);
    if (lastFocused === pane) lastFocused = null;
  };
}

export function markChatPaneFocused(pane: ChatPane): void {
  lastFocused = pane;
}

/**
 * Of several message boxes on screen, the one a bare Enter means (TASK-4975):
 * the pinned bot's, else the one used last. Undefined when neither is there.
 */
export function preferredInput<T extends HTMLElement>(inputs: T[], pinnedBot: string | null): T | undefined {
  const inputOf = (pane: ChatPane) => inputs.find((input) => pane.element()?.contains(input));
  const shown = panes.filter(inputOf);
  const pinned = shown.filter((pane) => pane.context().botId === pinnedBot);
  const lastUsed = (among: ChatPane[]) => among.find((pane) => pane === lastFocused);
  const pane = lastUsed(pinned) ?? pinned[0] ?? lastUsed(shown);
  return pane && inputOf(pane);
}

function onScreen(pane: ChatPane): boolean {
  const element = pane.element();
  return !!element?.isConnected && (element.checkVisibility?.() ?? true);
}

/**
 * The chat an action means: the one last typed in, else the one in the
 * address, else the first on screen. With `botId`, only that bot's chat.
 */
export function activeChat(botId?: string): ChatActionContext | null {
  const visible = panes.filter((pane) => onScreen(pane) && (!botId || pane.context().botId === botId));
  if (!visible.length) return null;
  if (lastFocused && visible.includes(lastFocused)) return lastFocused.context();
  const routed = chatRouteBot(window.location.pathname);
  return (visible.find((pane) => pane.context().botId === routed) ?? visible[0]).context();
}
