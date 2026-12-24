"use client";

import { useRef, type ReactNode } from "react";
import ChatUI from "./ChatUI";
import { useDragResize } from "./useDragResize";
import { useSplitView } from "./useSplitView";
import { useBots } from "@/lib/useBots";
import { useRoutePaneNavDock } from "./useRoutePaneNavDock";
import PinnedPaneUnpinButton from "./PinnedPaneUnpinButton";
import AutopilotToggle from "./AutopilotToggle";
import { useAvatarChatSide, useWorkspaceChatPane } from "./workspaceChatPane";
import { X } from "lucide-react";

/**
 * Keeps a pinned chat mounted beside URL-driven dashboard content. Chat routes
 * deliberately bypass this wrapper because ChatSplitLayout already owns their
 * pinned-chat semantics; voice/avatar remain fullscreen surfaces.
 */
export default function WorkspaceSplitLayout({
  children,
  pathname,
}: {
  children: ReactNode;
  pathname: string;
}) {
  const { pinnedBot, avatarOnly, split } = useWorkspaceChatPane(pathname);
  // The avatar page's own conversation and the rail's extra panes are not pins.
  const shownPin = split && !avatarOnly ? pinnedBot : null;
  const setPinnedBot = useSplitView((state) => state.setPinnedBot);
  const removeExtraPane = useSplitView((state) => state.removeExtraPane);
  // TASK-3654: the bot rail's extra panes open on the avatar page's chat side.
  const avatarSide = useAvatarChatSide(pathname);
  const sidePanes = avatarSide.panes;
  const { bots } = useBots();
  const { containerRef, leftPct, isDragging, handleProps } = useDragResize(
    "chat-split-ratio",
    55,
  );
  const routePaneRef = useRef<HTMLElement>(null);

  useRoutePaneNavDock({
    active: split,
    isDragging,
    owner: "workspace-split",
    routePaneRef,
  });

  // One tree for both layouts: the route pane keeps its position, so opening or
  // closing the chat pane never remounts the page (the avatar's WebGL scene).
  if (sidePanes.length === 0 && (!split || !pinnedBot)) {
    return (
      <div className="absolute inset-0 flex min-h-0 w-full overflow-hidden">
        {null}
        {null}
        <section className="absolute inset-0 overflow-y-auto overflow-x-hidden app-scroll-container">
          {children}
        </section>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`absolute inset-0 flex min-h-0 w-full overflow-hidden ${
        isDragging ? "select-none" : ""
      }`}
      data-workspace-split="true"
    >
      <section
        data-workspace-pane="chat"
        className="workspace-chat-pane relative h-full min-h-0 min-w-0 overflow-hidden"
        data-lead-pane={!!shownPin || undefined}
        style={{ width: `${leftPct}%` }}
        aria-label={sidePanes.length > 1 ? "Chat panes" : avatarOnly ? `${pinnedBot} chat` : `Pinned ${pinnedBot} chat`}
      >
        {sidePanes.length > 1 || (sidePanes.length === 1 && sidePanes[0] !== avatarSide.lead) ? (
          <div className="flex h-full min-h-0 w-full flex-row">
            {sidePanes.map((slug, i) => (
              <div
                key={slug}
                data-chat-pane={slug}
                data-lead-pane={slug === shownPin || undefined}
                className={`relative h-full min-h-0 min-w-0 flex-1 overflow-hidden ${i > 0 ? "border-l border-white/10" : ""}`}
              >
                <ChatUI botId={slug} isPrimary={i === 0} />
                {slug !== avatarSide.lead && (
                  <button
                    type="button"
                    onClick={() => removeExtraPane(slug)}
                    data-pane-corner-control=""
                    className="absolute left-3 top-3 z-[70] flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-slate-950/55 text-white/70 shadow-lg shadow-black/25 backdrop-blur-md transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/80"
                    aria-label={`Close ${bots.find((bot) => bot.slug === slug)?.name ?? slug} pane`}
                    title={`Close ${bots.find((bot) => bot.slug === slug)?.name ?? slug} pane`}
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : pinnedBot ? <ChatUI botId={pinnedBot} isPrimary /> : null}
        {/* The avatar toolbar's conversation button closes its own pane. */}
        {pinnedBot && !avatarOnly && <PinnedPaneUnpinButton
          botName={bots.find((bot) => bot.slug === pinnedBot)?.name ?? pinnedBot}
          onUnpin={() => setPinnedBot(null)}
        />}
        {pinnedBot && sidePanes.length <= 1 && <AutopilotToggle
          botId={pinnedBot}
          botName={bots.find((bot) => bot.slug === pinnedBot)?.name ?? pinnedBot}
        />}
      </section>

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

      <section
        ref={routePaneRef}
        data-workspace-pane="route"
        className="workspace-route-pane app-scroll-container relative h-full min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden"
        aria-label="Current app page"
      >
        {children}
      </section>
    </div>
  );
}
