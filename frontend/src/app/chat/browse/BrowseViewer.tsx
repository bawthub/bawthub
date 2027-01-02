"use client";

import { memo, useRef } from "react";
import { X } from "lucide-react";
import { useStore } from "zustand";
import { getPalette } from "@/lib/botColorUtils";
import { BotChip } from "@/lib/bots/BotChip";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { ViewportOverlay } from "@/lib/ui/ViewportOverlay";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useBots } from "@/lib/useBots";
import { useChatPaneBot } from "../chatPaneBot";
import PageHandoffCard from "../PageHandoffCard";
import { useImageZoom } from "../useImageZoom";
import type { BrowseSession } from "./browseSessions";
import { showFullScreen, useBrowsePane, useBrowseStanding, type BrowsePane } from "./browsePane";
import BrowsePicture, { lastPicture } from "./BrowsePicture";
import { saidOf } from "./browseWords";

const WATCHING = { live: "Following latest", idle: "Idle", ended: "Ended", turn: "Your turn" };

/** The pane's browser session full screen, if the reader opened one. It always shows the newest picture. */
export default memo(function BrowseViewer({ store }: Pick<BrowsePane, "store">) {
  // Memoized, and closed it reads nothing else: the pane around it renders with every streamed token.
  const key = useStore(store, (state) => state.viewer);
  return key ? <OpenViewer session={key} /> : null;
});

function OpenViewer({ session: key }: { session: string }) {
  const { data, store } = useBrowsePane();
  const session = data.sessions.find((one) => one.key === key);
  return session ? <Viewer session={session} onClose={() => showFullScreen(store, null)} /> : null;
}

function Viewer({ session, onClose }: { session: BrowseSession; onClose: () => void }) {
  useBackClosesViewer();
  const { state, page } = useBrowseStanding(session);
  const surface = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const { steps } = session;
  const newest = steps[steps.length - 1];
  const shown = lastPicture(steps);
  const turn = state === "turn" && !!page;
  const { zoom, zoomed, reset, zoomIn } = useImageZoom(surface, frame, !!shown && !turn);
  const said = saidOf(newest, steps[steps.length - 2]);
  // Zoomed in, the preview-size copy blurs.
  const picture = shown?.picture && zoomed ? { ...shown.picture, urls: { original: shown.picture.urls.original } } : shown?.picture ?? null;
  return (
    <ViewportOverlay onClose={onClose} role="dialog" aria-modal="true" aria-label="Browser, full screen" data-browse-viewer=""
      className="fixed inset-0 z-popup flex flex-col bg-slate-950 pb-[env(safe-area-inset-bottom,0px)] pt-[env(safe-area-inset-top,0px)] text-white">
      <div className="flex min-h-14 shrink-0 items-center gap-2.5 pl-3 pr-1.5">
        <Who />
        <span role="status" className={`min-w-0 flex-1 truncate text-body ${turn ? "font-semibold text-amber-200" : "text-white/75"}`}>{WATCHING[state]}</span>
        <button type="button" onClick={onClose} aria-label="Close full screen"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-white/70 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300">
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
      {turn ? (
        <div className="min-h-0 flex-1 overflow-y-auto"><div className="mx-auto max-w-[52rem]"><PageHandoffCard page={page} still={session.handoff?.picture ?? undefined} /></div></div>
      ) : (
        <div ref={surface} className="relative min-h-0 flex-1 overflow-hidden" style={{ touchAction: "none" }}>
          <div ref={frame} className="h-full w-full">
            <div className="h-full w-full" style={{ transform: zoomed ? `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})` : undefined, cursor: zoomed ? "grab" : "zoom-in" }}>
              <BrowsePicture picture={picture} alt={said} empty={state === "live" ? "Waiting for the first picture" : "No picture"} />
            </div>
          </div>
          {shown && shown !== newest && (
            <span className="pointer-events-none absolute bottom-2 left-3 rounded bg-[#111c31ee] px-1.5 py-0.5 text-caption">Last picture · Step {shown.number}</span>
          )}
        </div>
      )}
      <div className="mx-auto w-full max-w-[60rem] shrink-0 px-3 pb-2 pt-2.5">
        {!turn && <p role="status" className={`line-clamp-2 min-h-[2.9em] text-body leading-[1.45] [overflow-wrap:anywhere] ${newest.failed ? "text-[#ffb2b2]" : "text-white/85"}`}>{said}</p>}
        <div className="flex min-h-11 items-center justify-between text-label text-white/65">
          {shown && !turn ? (
            <button type="button" onClick={zoomed ? reset : zoomIn} className="-ml-2 inline-flex min-h-11 items-center rounded px-2 text-cyan-200 hover:text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300">
              {zoomed ? "Fit" : "Zoom in"}
            </button>
          ) : <span />}
          <span className="tabular-nums">Step {newest.number} of {steps.length}</span>
        </div>
      </div>
    </ViewportOverlay>
  );
}

function Who() {
  const slug = useChatPaneBot();
  const { bots } = useBots();
  const colors = useBotColors();
  const bot = bots.find((one) => one.slug === slug);
  return bot ? <BotChip name={bot.name} palette={getPalette(colors, bot.display_color ?? bot.color)} avatar={bot.avatar} avatarRender={bot.avatar_render} size="sm" variant="plain" /> : null;
}
