import { create } from "zustand";
import type { OpenedArtifact } from "@/app/(app)/(dashboard)/playground/api";

type ChatArtifact = {
  opened: OpenedArtifact;
  senderName: string;
  /** The pane the viewer covers; null, or one that has since closed, means the window. */
  pane: HTMLElement | null;
};

/**
 * The Playground item opened from a chat card. It lives outside the card
 * because chat rows unmount as the chat scrolls, and the chat stays usable
 * while the item is open beside it.
 */
export const useChatArtifactViewer = create<{
  item: ChatArtifact | null;
  show: (item: ChatArtifact) => void;
  close: () => void;
}>((set) => ({
  item: null,
  show: (item) => set({ item }),
  close: () => set({ item: null }),
}));

const PANES = "[data-chat-pane], .workspace-chat-pane, .workspace-route-pane";

/**
 * The pane an item opened from `card` covers. From the pinned chat
 * (`data-lead-pane`) it is the next pane along, so the chat stays in view;
 * from any other chat it is that chat's own pane.
 */
export function viewerPane(card: Element | null): HTMLElement | null {
  const own = card?.closest<HTMLElement>(PANES) ?? null;
  if (!own?.hasAttribute("data-lead-pane")) return own;
  const panes = [...own.ownerDocument.querySelectorAll<HTMLElement>(PANES)];
  return panes[panes.indexOf(own) + 1] ?? own;
}
