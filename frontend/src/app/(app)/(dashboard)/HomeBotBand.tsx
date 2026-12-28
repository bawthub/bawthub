"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useHomeBotOrder } from "./useHomeBotOrder";
import { BotTile } from "@/app/_components/BotTile";
import FloatingBotList from "@/app/(app)/FloatingBotList";
import { requestBotActions } from "@/app/(app)/botActionsRequest";
import { useBotColors } from "@/lib/bots/useBotColors";
import Link from "@/lib/AppLink";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import { arrangeAvatarPage } from "@/app/avatar/avatarPane";
import { getPalette } from "@/lib/botColorUtils";
import type { BotSlug } from "@/lib/botSlug";
import { HOME_PINNED_BOTS_KEY, toggleHomePin } from "./homeBotGroups";
import { usePreferences } from "@/lib/preferences";
import { useSteadyOrder } from "@/lib/useSteadyOrder";
import { useLongPress } from "@/app/(app)/longPress";
import { Pin } from "lucide-react";
import HomeBotMenu from "./HomeBotMenu";
import { isContextMenuKey } from "./homeBotMenuPlacement";

/** Home's direct-to-chat roster: the same tiles, order and live-turn signal as the bot surfaces. */
export default function HomeBotBand() {
  const { bots, isLoading, visibleBots, sortedBots: liveOrder, pins, busyIds, activityReady } = useHomeBotOrder();
  // TASK-3518: tiles keep their place while the page is open; working shows on the tile.
  const sortedBots = useSteadyOrder(liveOrder, (bot) => bot.slug, !isLoading && activityReady, pins.join(","));
  const prefs = usePreferences();
  const colors = useBotColors();
  const navigateToBot = useNavigateToBot();
  const stripRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; scrollLeft: number; dragging: boolean } | null>(null);
  const suppressClickUntilRef = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [scrollEdges, setScrollEdges] = useState({ left: false, right: false });
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const update = () => setScrollEdges({
      left: strip.scrollLeft > 2,
      right: strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 2,
    });
    const observer = new ResizeObserver(update);
    observer.observe(strip);
    if (strip.firstElementChild) observer.observe(strip.firstElementChild);
    strip.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      strip.removeEventListener("scroll", update);
    };
  }, []);

  // Match the bot settings roster: vertical wheel motion advances the horizontal strip.
  // A native wheel listener is needed to prevent the page from scrolling instead.
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const onWheel = (event: WheelEvent) => {
      const maxScroll = strip.scrollWidth - strip.clientWidth;
      if (maxScroll <= 0) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      strip.scrollLeft = Math.max(0, Math.min(maxScroll, strip.scrollLeft + delta));
    };
    strip.addEventListener("wheel", onWheel, { passive: false });
    return () => strip.removeEventListener("wheel", onWheel);
  }, []);

  // Mouse drag scrolls the strip; touch stays native so swipes keep their momentum.
  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse" || event.button !== 0 || event.currentTarget.scrollWidth <= event.currentTarget.clientWidth) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: event.currentTarget.scrollLeft,
      dragging: false,
    };
  }, []);
  const onPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.startX;
    if (!drag.dragging) {
      if (Math.abs(dx) < 4 || Math.abs(dx) < Math.abs(event.clientY - drag.startY)) return;
      drag.dragging = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      setDragging(true);
    }
    event.preventDefault();
    event.currentTarget.scrollLeft = drag.scrollLeft - dx;
  }, []);
  const onPointerEnd = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (drag.dragging) suppressClickUntilRef.current = Date.now() + 150;
    dragRef.current = null;
    setDragging(false);
  }, []);
  const onClickCapture = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (Date.now() > suppressClickUntilRef.current) return;
    event.preventDefault();
    event.stopPropagation();
  }, []);
  const onStripKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
    event.preventDefault();
    event.currentTarget.scrollBy({ left: event.key === "ArrowRight" ? 180 : -180, behavior: "smooth" });
  }, []);

  const edgeMask = scrollEdges.left && scrollEdges.right
    ? "linear-gradient(to right, transparent, black 36px, black calc(100% - 36px), transparent)"
    : scrollEdges.left
      ? "linear-gradient(to right, transparent, black 36px)"
      : scrollEdges.right
        ? "linear-gradient(to right, black calc(100% - 36px), transparent)"
        : undefined;

  const pinSet = useMemo(() => new Set(pins), [pins]);
  const [menu, setMenu] = useState<{ slug: string; anchor: HTMLElement } | null>(null);
  const openMenu = useCallback((slug: string, anchor: HTMLElement) => setMenu({ slug, anchor }), []);
  const menuAnchor = menu?.anchor ?? null;
  const closeMenu = useCallback((opts?: { restoreFocus?: boolean }) => {
    setMenu(null);
    if (menuAnchor && opts?.restoreFocus) menuAnchor.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [menuAnchor]);
  const menuBot = menu ? visibleBots.find((bot) => bot.slug === menu.slug) : undefined;
  const working = visibleBots.filter((bot) => busyIds.has(bot.slug)).length;
  const onSelect = (slug: string) => navigateToBot(slug as BotSlug, { surface: "chat" });

  return (
    <section aria-label="Chat with a bot" className="relative min-w-0 rounded-2xl border border-white/10 bg-slate-900/45 px-3 py-2 sm:px-4">
      {/* Keeps its line when nobody is working, so the page below stays put. */}
      <div className="flex min-h-[1lh] items-center gap-1.5 px-0.5 text-caption text-cyan-200/85" role="status" aria-label={working > 0 ? `${working} working` : undefined}>
        {working > 0 && <>
          <span className="h-2 w-2 rounded-full bg-cyan-400" aria-hidden="true" />
          {working} working
        </>}
      </div>
      <div
        ref={stripRef}
        role="group"
        aria-label="Choose a bot; use left and right arrow keys to scroll"
        tabIndex={0}
        onKeyDown={onStripKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onClickCapture={onClickCapture}
        style={{ maskImage: edgeMask }}
        className={`min-w-0 overflow-x-auto overscroll-x-contain rounded-lg scrollbar-hide touch-pan-x focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-cyan-300 ${dragging ? "cursor-grabbing select-none" : "cursor-grab"}`}
      >
        <div className="flex min-h-[119px] w-max min-w-full items-stretch gap-3 px-0.5 py-2">
          {visibleBots.length > 0 ? (
            sortedBots.map((bot) => (
              <HomeBotSlot
                key={bot.slug}
                slug={bot.slug}
                pinned={pinSet.has(bot.slug)}
                onOpenMenu={openMenu}
              >
                {(consumeHoldClick) => (
                  <BotTile
                    avatar={bot.avatar}
                    avatarRender={bot.avatar_render}
                    name={bot.name || bot.slug}
                    palette={getPalette(colors, bot.color)}
                    isSelected={false}
                    status={{ busy: busyIds.has(bot.slug) }}
                    onSelect={() => { if (!consumeHoldClick()) onSelect(bot.slug); }}
                    tabIndex={0}
                    menuExpanded={menu?.slug === bot.slug}
                  />
                )}
              </HomeBotSlot>
            ))
          ) : (
            <span className="py-7 text-body text-white/65">
              {isLoading ? "Loading bots…" : bots.length > 0 ? "All bots are hidden." : "Bot list unavailable."}
              {!isLoading && <Link href="/chat" className="ml-2 text-cyan-200 underline">Open Chat</Link>}
            </span>
          )}
        </div>
      </div>
      {/* The global rail is not mounted on Home. Its action-only instance keeps
          right-click actions identical, without adding another visible botbar. */}
      <FloatingBotList actionsOnly />
      {menuBot && menu && (
        <HomeBotMenu
          slug={menuBot.slug}
          name={menuBot.name || menuBot.slug}
          avatar={menuBot.avatar}
          avatarRender={menuBot.avatar_render}
          palette={getPalette(colors, menuBot.color)}
          pinned={pinSet.has(menuBot.slug)}
          anchor={menu.anchor}
          onViewAvatar={() => {
            // As the Chat menu's Avatar layout: this bot alone, with no chat beside or over it.
            arrangeAvatarPage({ conversation: false, aside: true });
            navigateToBot(menuBot.slug as BotSlug, { surface: "avatar" });
          }}
          onTogglePin={() => prefs.set(HOME_PINNED_BOTS_KEY, toggleHomePin(pins, menuBot.slug))}
          onMoreActions={() => requestBotActions(menuBot.slug as BotSlug, menu.anchor)}
          onClose={closeMenu}
        />
      )}
    </section>
  );
}

/**
 * One Home tile's gestures (TASK-1668): right-click, touch hold and the
 * keyboard Context Menu / Shift+F10 open Home's bot menu. A swipe cancels the
 * hold (native horizontal scroll is untouched), and the click after a hold
 * never opens chat.
 */
function HomeBotSlot({
  slug, pinned, onOpenMenu, children,
}: {
  slug: string;
  pinned: boolean;
  onOpenMenu: (slug: string, anchor: HTMLElement) => void;
  children: (consumeHoldClick: () => boolean) => React.ReactNode;
}) {
  const open = useCallback((el: HTMLElement) => onOpenMenu(slug, el), [onOpenMenu, slug]);
  const hold = useLongPress(open);
  return (
    <div
      className="home-bot-slot relative shrink-0 select-none [-webkit-touch-callout:none]"
      data-home-pinned={pinned || undefined}
      onPointerDown={(e) => hold.down(e)}
      onPointerMove={(e) => hold.move(e)}
      onPointerUp={(e) => hold.up(e)}
      onPointerCancel={() => hold.cancel()}
      onContextMenu={(event) => {
        event.preventDefault();
        // A touch hold is the gesture's (Android also fires contextmenu for it).
        if (hold.active || hold.fired) return;
        open(event.currentTarget);
      }}
      onKeyDown={(event) => {
        if (isContextMenuKey(event)) {
          event.preventDefault();
          open(event.currentTarget);
        }
      }}
    >
      {children(() => hold.consumeClick())}
      {pinned && (
        <span
          className="pointer-events-none absolute right-1 top-1 rounded-full bg-slate-950/70 p-1 text-cyan-200 ring-1 ring-cyan-200/30"
          title="Pinned to front of Home"
        >
          <Pin className="h-3 w-3" aria-hidden="true" />
          <span className="sr-only">Pinned to front of Home</span>
        </span>
      )}
    </div>
  );
}
