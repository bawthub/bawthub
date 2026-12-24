"use client";

import { Fragment, useRef } from "react";
import { Columns2, Rows2, X } from "lucide-react";
import ChatUI from "./ChatUI";
import { useMultiResize } from "./useMultiResize";
import { useSplitLayout, useSplitView } from "./useSplitView";
import { useRoutePaneNavDock } from "./useRoutePaneNavDock";
import { resolvePanes } from "./splitPanes";
import { useBots } from "@/lib/useBots";
import { useActiveBot } from "@/app/useSelectedBot";
import PinnedPaneUnpinButton from "./PinnedPaneUnpinButton";

const paneButton =
  "flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-slate-950/55 text-white/70 shadow-lg shadow-black/25 backdrop-blur-md transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/80";

/**
 * Split-screen chat wrapper (TASK-155, TASK-498, TASK-969). Renders the URL
 * bot (or the pinned bot, then the URL bot) plus any extra panes from the bot
 * rail, as columns or rows, over ONE shared per-bot store + ONE multiplexed
 * SSE: every pane is a plain <ChatUI botId=…>. The first pane `isPrimary` owns
 * the viewport-fixed overlays. Pane count is bounded by room (MIN_PANE_PX) and
 * MAX_PANES. Narrow windows support explicitly chosen rows; when space runs
 * out, keep extras saved for when there is room again.
 */
export default function ChatSplitLayout() {
  const { bots } = useBots();
  const urlBot = useActiveBot() ?? "";
  const extraPanes = useSplitView((s) => s.extraPanes);
  const removeExtraPane = useSplitView((s) => s.removeExtraPane);
  const setOrientation = useSplitView((s) => s.setOrientation);
  const pinnedBot = useSplitView((s) => s.pinnedBot);
  const setPinnedBot = useSplitView((s) => s.setPinnedBot);
  const { orientation, maxPanes, canSwitch } = useSplitLayout();

  const isValid = (slug: string) => bots.some((b) => b.slug === slug);
  const panes = resolvePanes({ urlBot, pinnedBot, extraPanes, isValid, maxPanes });
  const split = panes.length > 1;
  const columns = orientation === "columns";

  const { containerRef, sizes, dragging, dividerProps } = useMultiResize(Math.max(panes.length, 1), orientation);
  const lastPaneRef = useRef<HTMLDivElement>(null);

  useRoutePaneNavDock({
    active: split && columns,
    isDragging: dragging != null,
    owner: "chat-split",
    routePaneRef: lastPaneRef,
    // Retarget when the last pane changes (pane added/removed or reordered).
    targetKey: `${orientation}:${panes.join(",")}`,
  });

  if (!split) {
    // Single pane — always URL-driven, so the visible bot matches the URL.
    return <ChatUI />;
  }

  const nameOf = (slug: string) => bots.find((b) => b.slug === slug)?.name ?? slug;
  const pinnedLeads = !!pinnedBot && panes[0] === pinnedBot;

  return (
    <div
      ref={containerRef}
      data-split-orientation={orientation}
      className={`flex h-full min-h-0 w-full ${columns ? "flex-row" : "flex-col"} ${dragging != null ? "select-none" : ""}`}
    >
      {panes.map((slug, i) => {
        const isUrlPane = slug === urlBot;
        const isPinnedPane = pinnedLeads && i === 0;
        const last = i === panes.length - 1;
        return (
          <Fragment key={slug}>
            {i > 0 && (
              <div
                {...dividerProps(i - 1)}
                role="separator"
                aria-orientation={columns ? "vertical" : "horizontal"}
                aria-label="Resize chat panes"
                aria-valuenow={Math.round(sizes.slice(0, i).reduce((a, b) => a + b, 0))}
                className={`group relative z-30 flex shrink-0 items-stretch ${
                  columns ? "w-1.5 cursor-col-resize" : "h-1.5 cursor-row-resize"
                } ${dragging === i - 1 ? "bg-cyan-500/40" : "bg-white/5 hover:bg-cyan-500/25"}`}
                style={{ touchAction: "none" }}
              >
                <div
                  className={`pointer-events-none absolute [@media(pointer:coarse)]:pointer-events-auto ${
                    columns ? "inset-y-0 left-1/2 w-8 -translate-x-1/2" : "inset-x-0 top-1/2 h-8 -translate-y-1/2"
                  }`}
                  aria-hidden="true"
                />
              </div>
            )}
            <div
              ref={last ? lastPaneRef : undefined}
              data-chat-pane={slug}
              data-lead-pane={isPinnedPane || undefined}
              className="relative min-h-0 min-w-0 overflow-hidden"
              style={columns ? { width: `${sizes[i]}%`, height: "100%" } : { height: `${sizes[i]}%`, width: "100%" }}
            >
              {/* The URL pane stays the bare URL-driven ChatUI (deep links,
                  ?message= anchors); other panes are pinned to their bot. */}
              {isUrlPane && !isPinnedPane ? <ChatUI isPrimary={i === 0 ? undefined : false} /> : <ChatUI botId={slug} isPrimary={i === 0} />}
              {isPinnedPane && <PinnedPaneUnpinButton botName={nameOf(slug)} onUnpin={() => setPinnedBot(null)} />}
              {(!isUrlPane && !isPinnedPane) || (last && canSwitch) ? (
                <div
                  // Top-left: the floating bot rail covers every pane's right
                  // edge, and the primary nav docks over the last column's top,
                  // so that pane's controls sit just below the nav.
                  data-pane-corner-control=""
                  className={`absolute left-3 z-[70] flex gap-2 ${last && columns ? "top-16" : "top-3"}`}
                >
                  {last && canSwitch && (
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
                  {!isUrlPane && !isPinnedPane && (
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
              ) : null}
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
