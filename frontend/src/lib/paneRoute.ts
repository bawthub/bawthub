import { createContext } from "react";

/**
 * TASK-5004: a chat pane that isn't the one the address names (the other side
 * of a split, a pinned chat beside a page) keeps its own conversation. Null
 * everywhere else.
 */
export interface PaneRoute {
  thread: string | null;
  /** Shows the address in this pane; false when it is for the app to open. */
  open: (url: string) => boolean;
}

export const PaneRouteContext = createContext<PaneRoute | null>(null);
