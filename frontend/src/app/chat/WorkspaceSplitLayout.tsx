"use client";

import { Fragment, memo, useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Columns2, Rows2, X } from "lucide-react";
import LazyChatUI from "./LazyChatUI";
import { ChatPaneDivider } from "./ChatPaneDivider";
import { PaneRow } from "./PaneRow";
import { useChatSplitState } from "./chatSplit";
import { assignPaneKeys, NO_PANE_KEYS } from "./splitPanes";
import { useDragResize } from "./useDragResize";
import { useSplitView } from "./useSplitView";
import { useBots } from "@/lib/useBots";
import { useRoutePaneNavDock } from "./useRoutePaneNavDock";
import PinnedPaneUnpinButton from "./PinnedPaneUnpinButton";
import AutopilotToggle from "./AutopilotToggle";
import { pinnedChatPageLink } from "./pinnedChatLink";
import { useAvatarChatSide, useWorkspaceChatPane } from "./workspaceChatPane";
import dynamic from "@/lib/lazyImport";
import { isStartRoute, useStartPane } from "../start/startPane";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { ChatRecoveryContext } from "@/lib/RecoverySurface";

/** Layout changes (a resize, the page beside it) never re-render the chat. */
const ChatUI = memo(LazyChatUI);
const ChatVoiceEngine = dynamic<{ selectedBot: string }>(() => import("./voice/ChatVoiceEngine"), { loading: () => null });

const paneButton =
  "flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-slate-950/55 text-white/70 shadow-lg shadow-black/25 backdrop-blur-md transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/80";

/** A corner button's place in the pane the menus lie over: under the top menu
 *  and its rows (jobs, notices), clear of the bot rail on the right. The menu
 *  stays put over an iOS keyboard, so this doesn't use --app-content-top-inset. */
const UNDER_MENU_TOP =
  "calc(var(--app-nav-height, 56px) + var(--event-row-offset, 0px) + var(--chat-strip-offset, 0px) + 0.75rem)";
const UNDER_MENU_RIGHT = "calc(var(--app-bot-rail-width, 0px) + 0.75rem)";

/**
 * Every chat pane in the app, and the page beside them (TASK-155, TASK-498,
 * TASK-969). A chat stays mounted for as long as it is on screen, so a reply it
 * is speaking and a half-written draft survive panes being added, closed,
 * pinned, turned or navigated (TASK-4056).
 *
 * To hold that, every state below renders one tree: the chats as one keyed
 * list, a divider, the route, with only attributes and styles changing. On chat
 * routes the list is the split (useChatSplitState) and the route is hidden
 * unless it has something of its own to show; on other pages the list is the
 * pin, or the avatar page's chats, beside the route.
 */
export default function WorkspaceSplitLayout({
  children,
  pathname,
}: {
  children: ReactNode;
  pathname: string;
}) {
  const { pinnedBot, ownChat, split } = useWorkspaceChatPane(pathname);
  // A page's own conversation and the rail's extra panes are not pins.
  const shownPin = split && !ownChat ? pinnedBot : null;
  const setPinnedBot = useSplitView((state) => state.setPinnedBot);
  const removeExtraPane = useSplitView((state) => state.removeExtraPane);
  const setOrientation = useSplitView((state) => state.setOrientation);
  // TASK-3654: the bot rail's extra panes open on the avatar page's chat side.
  const avatarSide = useAvatarChatSide(pathname);
  const sidePanes = avatarSide.panes;
  const { bots } = useBots();
  const chatSplit = useChatSplitState(pathname);
  const { onChat, urlBot, lead, sizes } = chatSplit;
  // The start page is the main thing on screen, so it keeps its own, wider share.
  const usual = useDragResize(DEVICE_PREF_KEYS.chatSplitRatio, 55);
  const start = useDragResize(DEVICE_PREF_KEYS.startSplitRatio, 40);
  const { leftPct, isDragging, handleProps } = isStartRoute(pathname) ? start : usual;
  const { containerRef: usualRef } = usual;
  const { containerRef: startRef } = start;
  const containerRef = useCallback((el: HTMLDivElement | null) => {
    usualRef.current = el;
    startRef.current = el;
  }, [usualRef, startRef]);
  const routePaneRef = useRef<HTMLElement>(null);
  const lastPaneRef = useRef<HTMLDivElement>(null);

  // A chat that failed to open offers the way back to its bot's main chat.
  const navigate = useNavigate();
  const returnToChat = useCallback(() => {
    if (urlBot) navigate(`/chat/${encodeURIComponent(urlBot)}`, { replace: true });
  }, [urlBot, navigate]);
  const recovery = useMemo(() => (onChat && urlBot ? { returnToChat } : null), [onChat, urlBot, returnToChat]);

  const chats = onChat ? chatSplit.panes : sidePanes.length > 0 ? sidePanes : split && pinnedBot ? [pinnedBot] : [];
  // TASK-4909: a phone's start page has no chat pane, so nothing there would
  // speak the bot's first hello.
  const startBot = useStartPane((state) => state.bot);
  const unseenStartBot = isStartRoute(pathname) && startBot && !chats.includes(startBot) ? startBot : null;
  const [paneKeys, setPaneKeys] = useState(NO_PANE_KEYS);
  const keys = assignPaneKeys(paneKeys, chats, urlBot);
  if (keys !== paneKeys) setPaneKeys(keys);

  const workspaceSplit = !onChat && chats.length > 0;
  const chatBeside = onChat && chats.length > 1;
  const columns = chatSplit.orientation === "columns";
  const rows = chatBeside && !columns;
  // A chat route's own page takes the place of the chats, except a pin's.
  const { page } = chatSplit;
  const besidePage = page && !!lead && lead !== urlBot;
  const dragging = isDragging || chatSplit.dragging != null;
  // The avatar page's list of panes; a lone pin or conversation needs no frame.
  const framed = sidePanes.length > 1 || (sidePanes.length === 1 && sidePanes[0] !== avatarSide.lead);

  useRoutePaneNavDock({
    active: split || (chatBeside && columns && (!page || besidePage)),
    isDragging: dragging,
    owner: "workspace-split",
    routePaneRef: onChat && !page ? lastPaneRef : routePaneRef,
    // Retarget when the last pane changes (pane added/removed or reordered).
    targetKey: `${chatSplit.orientation}:${page}:${chats.join(",")}`,
  });

  const nameOf = (slug: string) => bots.find((bot) => bot.slug === slug)?.name ?? slug;

  return (
    <ChatRecoveryContext.Provider value={recovery}>
    <div
      ref={onChat ? chatSplit.containerRef : containerRef}
      className={`absolute inset-0 flex min-h-0 w-full overflow-hidden ${rows ? "flex-col" : ""} ${dragging ? "select-none" : ""}`}
      data-workspace-split={workspaceSplit || undefined}
      data-split-orientation={chatBeside ? chatSplit.orientation : undefined}
    >
      {chats.length > 0 ? (
        <section
          data-workspace-pane={workspaceSplit ? "chat" : undefined}
          data-lead-pane={(workspaceSplit && !!shownPin) || undefined}
          onClick={workspaceSplit || besidePage ? (event) => {
            const page = pinnedChatPageLink(event);
            if (!page) return;
            event.preventDefault();
            navigate(page);
          } : undefined}
          className={`${workspaceSplit ? "workspace-chat-pane" : ""} relative min-h-0 min-w-0 overflow-hidden ${rows ? "w-full" : "h-full"} ${page && !besidePage ? "hidden" : ""}`}
          style={workspaceSplit ? { width: `${leftPct}%` } : { flex: `${besidePage ? sizes[0]! : 100} 1 0%` }}
          aria-label={onChat ? undefined : sidePanes.length > 1 ? "Chat panes" : ownChat ? `${pinnedBot} chat` : `Pinned ${pinnedBot} chat`}
        >
          <PaneRow order={chats.map((slug) => keys.byBot[slug]).join()} className={`flex h-full min-h-0 w-full ${rows ? "flex-col" : "flex-row"}`}>
            {chats.map((slug, i) => {
              const isLead = onChat ? slug === lead : slug === avatarSide.lead;
              const last = i === chats.length - 1;
              const canSwitch = chatBeside && last && chatSplit.canSwitch;
              const canClose = !isLead && (onChat ? chatBeside && slug !== urlBot : framed);
              // The menus dock over the last column, or lie across the top row.
              const underMenu = chatBeside && (columns ? last : i === 0);
              const covered = page && !(besidePage && isLead);
              return (
                <Fragment key={keys.byBot[slug]}>
                  {i > 0 && onChat && !covered && <ChatPaneDivider index={i - 1} split={chatSplit} />}
                  <div
                    ref={last ? lastPaneRef : undefined}
                    data-chat-pane={chatBeside || framed ? slug : undefined}
                    data-lead-pane={(isLead && (chatBeside || (framed && slug === shownPin))) || undefined}
                    className={`relative min-h-0 min-w-0 overflow-hidden ${rows ? "w-full" : "h-full"} ${isLead ? "z-0" : ""} ${workspaceSplit && i > 0 ? "border-l border-white/10" : ""} ${covered ? "hidden" : ""}`}
                    style={{ flex: `${onChat ? sizes[i]! : 1} 1 0%` }}
                  >
                    <ChatUI botId={slug} isPrimary={i === 0} />
                    {(canSwitch || canClose) && (
                      <div
                        // Top-left: the floating bot rail covers every pane's right
                        // edge.
                        data-pane-corner-control=""
                        className="absolute left-3 top-3 z-[70] flex gap-2"
                        style={underMenu ? { top: UNDER_MENU_TOP } : undefined}
                      >
                        {canSwitch && (
                          <button
                            type="button"
                            onClick={() => setOrientation(columns ? "rows" : "columns")}
                            className={paneButton}
                            aria-label={columns ? "Stack panes in rows" : "Place panes side by side"}
                            title={columns ? "Stack panes in rows" : "Place panes side by side"}
                          >
                            {columns ? <Rows2 className="h-4 w-4" /> : <Columns2 className="h-4 w-4" />}
                          </button>
                        )}
                        {canClose && (
                          <button
                            type="button"
                            onClick={() => removeExtraPane(slug)}
                            className={paneButton}
                            aria-label={`Close ${nameOf(slug)} pane`}
                            title={`Close ${nameOf(slug)} pane`}
                          >
                            <X className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    )}
                    {onChat && isLead && (
                      <PinnedPaneUnpinButton
                        botName={nameOf(slug)}
                        onUnpin={() => setPinnedBot(null)}
                        style={underMenu ? { top: UNDER_MENU_TOP, right: UNDER_MENU_RIGHT } : undefined}
                      />
                    )}
                  </div>
                </Fragment>
              );
            })}
          </PaneRow>
          {/* A page's own conversation isn't a pin; the page decides when it shows. */}
          {workspaceSplit && !ownChat &&pinnedBot && <PinnedPaneUnpinButton botName={nameOf(pinnedBot)} onUnpin={() => setPinnedBot(null)} />}
          {workspaceSplit && pinnedBot && sidePanes.length <= 1 && <AutopilotToggle botId={pinnedBot} botName={nameOf(pinnedBot)} />}
        </section>
      ) : null}

      {besidePage ? <ChatPaneDivider index={0} split={chatSplit} /> : workspaceSplit ? (
        <div
          {...handleProps}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize pinned chat and app panes"
          aria-valuemin={30}
          aria-valuemax={70}
          aria-valuenow={Math.round(leftPct)}
          className={`group relative z-30 flex w-1.5 shrink-0 cursor-col-resize items-stretch focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/80 ${
            isDragging ? "bg-cyan-500/40" : "bg-white/5 hover:bg-cyan-500/25"
          }`}
          style={{ touchAction: "none" }}
        >
          <span
            className="pointer-events-none absolute inset-y-0 left-1/2 w-8 -translate-x-1/2 [@media(pointer:coarse)]:pointer-events-auto"
            aria-hidden="true"
          />
          <span className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-white/15 group-hover:bg-cyan-300/40" />
        </div>
      ) : null}

      {/* The route keeps its position too, so opening or closing the chat pane
          never remounts the page (the avatar's WebGL scene). */}
      <section
        ref={routePaneRef}
        data-workspace-pane={workspaceSplit ? "route" : undefined}
        className={`${workspaceSplit ? "workspace-route-pane" : ""} app-scroll-container overflow-y-auto overflow-x-hidden ${
          onChat && !page ? "hidden" : workspaceSplit || besidePage ? `relative min-h-0 min-w-0 flex-1 ${rows ? "w-full" : "h-full"}` : "absolute inset-0"
        }`}
        style={besidePage ? { flex: `${100 - sizes[0]!} 1 0%` } : undefined}
        aria-label={workspaceSplit ? "Current app page" : undefined}
      >
        {children}
      </section>
      {unseenStartBot && <ChatVoiceEngine key={unseenStartBot} selectedBot={unseenStartBot} />}
    </div>
    </ChatRecoveryContext.Provider>
  );
}
