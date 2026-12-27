type ArtifactPopupRequest = {
  id: string;
  /** Opened from the pinned chat: cover the pane beside it, not the window. */
  beside: boolean;
};

const hosts = new Set<(request: ArtifactPopupRequest) => void>();
const openings = new Set<() => void>();

/** The host (ArtifactPopupHost) listens for items to open. */
export function onArtifactPopupRequest(handler: (request: ArtifactPopupRequest) => void): () => void {
  hosts.add(handler);
  return () => { hosts.delete(handler); };
}

/** For a small panel floating above the page: close when an item opens, or the item lands behind it. */
export function onArtifactPopupOpening(handler: () => void): () => void {
  openings.add(handler);
  return () => { openings.delete(handler); };
}

/**
 * Opens a Playground item over the current page, from anywhere. `from` is what
 * was clicked. False when this window has no host, so a link can navigate.
 */
export function openArtifactPopup(id: string, from: Element | null = null): boolean {
  if (hosts.size === 0) return false;
  const beside = inPinnedChat(from);
  for (const handler of openings) handler();
  for (const handler of hosts) handler({ id, beside });
  return true;
}

const PANES = "[data-chat-pane], .workspace-chat-pane, .workspace-route-pane";
const PINNED = "data-lead-pane";

export function inPinnedChat(from: Element | null): boolean {
  return from?.closest(PANES)?.hasAttribute(PINNED) ?? false;
}

/**
 * The pane next to the pinned chat, which an item opened from that chat covers
 * so the chat stays in view (TASK-3938). Null when nothing is beside it.
 */
export function paneBesidePinned(doc: Document): HTMLElement | null {
  const panes = [...doc.querySelectorAll<HTMLElement>(PANES)];
  // The chat side of a page can itself hold several chats; the pin is the innermost.
  return panes[panes.findLastIndex((pane) => pane.hasAttribute(PINNED)) + 1] ?? null;
}
