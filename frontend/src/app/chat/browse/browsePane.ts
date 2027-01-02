import { createContext, use, useMemo, useSyncExternalStore } from "react";
import { createStore, useStore, type StoreApi } from "zustand";
import { followedPage, type PageHandoff } from "@/lib/pageHandoff";
import { handedPage } from "../toolResults/browserResults";
import type { BrowseSession, BrowseSessions, BrowseState } from "./browseSessions";

/** What the reader did with the sessions' cards. Kept by the pane: a card leaves the page with its row. */
interface PaneState {
  /** The step whose steps list is open, by session: a step's key, or null for the newest. */
  open: Readonly<Record<string, string | null | undefined>>;
  /** Cards drawn big while the browser was in use, and not shrunk yet. */
  big: Readonly<Record<string, true | undefined>>;
  /** The session shown full screen. */
  viewer: string | null;
}

export interface BrowsePane {
  data: BrowseSessions;
  store: StoreApi<PaneState>;
  /** Go to a session's card and choose a step in it. */
  jump: (session: BrowseSession, step: string) => void;
}

export const newBrowseStore = () => createStore<PaneState>(() => ({ open: {}, big: {}, viewer: null }));

/** Null outside a chat's message list, where each call keeps its ordinary card. */
export const BrowsePaneContext = createContext<BrowsePane | null>(null);

export function useBrowsePane(): BrowsePane {
  const pane = use(BrowsePaneContext);
  if (!pane) throw new Error("A browser session is shown inside a message list only.");
  return pane;
}

/** `step`: null follows the newest, undefined closes the list. */
export const openSteps = (store: BrowsePane["store"], session: string, step: string | null | undefined) =>
  store.setState(({ open }) => ({ open: { ...open, [session]: step } }));

export const setBig = (store: BrowsePane["store"], session: string, big: boolean) => {
  if (!!store.getState().big[session] !== big) store.setState((state) => ({ big: { ...state.big, [session]: big || undefined } }));
};

export const showFullScreen = (store: BrowsePane["store"], session: string | null) => store.setState({ viewer: session });

export function useSteps(session: string) {
  const { store } = useBrowsePane();
  return useStore(store, (state) => state.open[session]);
}

const noPage = () => () => {};
const nothing = () => null;

/** How the session stands now. `turn`: it waits for the user, on `page`. */
export function useBrowseStanding(session: BrowseSession): { state: BrowseState | "turn"; page: PageHandoff | null } {
  const call = session.handoff?.call;
  const page = useMemo(() => (call ? handedPage(call) : null), [call]);
  const followed = page ? followedPage(page.id) : null;
  const now = useSyncExternalStore(followed?.subscribe ?? noPage, followed?.now ?? nothing);
  if (!page || !now) return { state: session.state, page: null };
  if (now.state === "waiting") return { state: "turn", page };
  // Handing a page over ends the bot's turn; it is told when the page is back.
  if (now.state === "cleared" || now.state === "done") return { state: session.state === "ended" ? "idle" : session.state, page };
  return { state: session.state === "live" ? "live" : "ended", page };
}
