"use client";

import { useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Virtualizer } from "@tanstack/react-virtual";
import type { ToolActivityCall } from "../activity/agentActivity";
import { turnToolCalls } from "../interleave";
import { BackgroundJobsPaneContext } from "../viewport/backgroundJobsPane";
import type { BrowsePlace, BrowseSession } from "./browseSessions";
import { createBrowseReader } from "./browseSessions";
import { BrowsePaneContext, newBrowseStore, openSteps, useBrowsePane, type BrowsePane } from "./browsePane";
import BrowseSessionCard from "./BrowseSessionCard";
import BrowseViewer from "./BrowseViewer";

type Row = { role: string; id?: string; replyToMessageId?: string; localNotice?: boolean };

/** One per message list: the browser sessions of its chat, and the one shown full screen. */
export function BrowseSessionsProvider({ messages, rowMessages, activity, inFlight, scrollerRef, virtualizer, children }: {
  messages: readonly Row[];
  /** What each drawn row shows, to find a card whose row isn't drawn. */
  rowMessages: readonly Row[];
  /** Tool calls by the message they answer. */
  activity: Record<string, ToolActivityCall[]>;
  /** The messages a bot is still answering. */
  inFlight: ReadonlySet<string>;
  scrollerRef: RefObject<HTMLElement | null>;
  virtualizer: Pick<Virtualizer<HTMLDivElement, Element>, "scrollToIndex">;
  children: ReactNode;
}) {
  const [read] = useState(createBrowseReader);
  const [store] = useState(newBrowseStore);
  const { landOn } = useContext(BackgroundJobsPaneContext);
  const data = useMemo(() => read(messages.flatMap(({ id }) => (id && activity[id]?.length ? [{ calls: activity[id], running: inFlight.has(id) }] : []))),
    [read, messages, activity, inFlight]);
  const rowOf = (session: BrowseSession) => rowMessages.findIndex((_, i) => turnToolCalls(rowMessages, i, activity)?.includes(session.steps[0].call));
  const latest = useRef(rowOf);
  useLayoutEffect(() => { latest.current = rowOf; });
  const pane = useMemo<BrowsePane>(() => ({
    data,
    store,
    jump: (session, step) => {
      flushSync(() => openSteps(store, session.key, step));
      const land = (tries: number) => {
        const card = scrollerRef.current?.querySelector<HTMLElement>(`[data-scroll-anchor="${CSS.escape(`browse:${session.key}`)}"]`);
        if (card) {
          landOn(card);
          card.querySelector<HTMLElement>(":scope > .tool-card-head")?.focus({ preventScroll: true });
          return;
        }
        const row = latest.current(session);
        if (row < 0 || !tries) return;
        virtualizer.scrollToIndex(row, { align: "center" });
        setTimeout(() => land(tries - 1), 70);
      };
      land(18);
    },
  }), [data, store, scrollerRef, landOn, virtualizer]);
  return <BrowsePaneContext.Provider value={pane}>{children}<BrowseViewer store={store} /></BrowsePaneContext.Provider>;
}

/** What stands at a browse call: its session's card, or the way back to it. */
export function BrowseCallPlace({ place: { kind, session, step } }: { place: BrowsePlace }) {
  const { jump } = useBrowsePane();
  if (kind === "card") return <BrowseSessionCard session={session} />;
  return (
    <button type="button" data-browse-link="" onClick={() => jump(session, step.key)}
      className="tool-card flex min-h-11 items-center justify-self-start rounded px-1 text-left text-label text-cyan-200 hover:text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300">
      ↑ web_browse · Step {step.number}
    </button>
  );
}
