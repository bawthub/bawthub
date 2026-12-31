"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { BotGroupLabel, BotTile } from "@/app/_components/BotTile";
import { useStreamingBotIds } from "@/app/chat/stream/useStreamingBotIds";
import { getPalette } from "@/lib/botColorUtils";
import { sortBySavedOrder, useBotOrder } from "@/lib/botOrder";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useBotListMessage } from "@/lib/bots/useBotListMessage";
import { useMouseDragScroll } from "@/lib/toolbarScroll";
import { attachWheelScrollsSideways } from "@/lib/ui/wheelScrollsSideways";
import { isAgentBot, useBots } from "@/lib/useBots";

/** The faded edge; a face under it counts as out of sight. */
const FADE_PX = 36;

export interface StripOverflow { left: boolean; right: boolean }

/**
 * Every bot's face in one sideways strip, chat bots then agents, in the saved
 * order. It slides by drag, swipe or wheel; the arrow keys, Home and End walk
 * the faces, and Enter or Space picks one.
 */
export default function BotRosterStrip({ selected, onSelect, includeInactive = false, onOverflow }: {
  selected: string | null;
  onSelect: (slug: string) => void;
  /** Lists inactive bots too (the Bots editor can reactivate them). */
  includeInactive?: boolean;
  /** For a parent with its own panel and arrows: which sides hide more bots.
   *  Without it the strip draws its panel and fades those sides itself. */
  onOverflow?: (more: StripOverflow, strip: HTMLElement) => void;
}) {
  const { bots } = useBots({ includeInactive });
  const colorMap = useBotColors();
  const streamingBotIds = useStreamingBotIds();
  const botOrder = useBotOrder();
  const emptyMessage = useBotListMessage("No bots available");
  const dragScroll = useMouseDragScroll();
  const groups = useMemo(() => {
    const ordered = sortBySavedOrder(bots, botOrder);
    return [
      { label: "Chat", bots: ordered.filter((bot) => !isAgentBot(bot)) },
      { label: "Agents", bots: ordered.filter(isAgentBot) },
    ].filter((group) => group.bots.length > 0);
  }, [bots, botOrder]);
  const slugs = groups.flatMap((group) => group.bots.map((bot) => bot.slug));
  // One Tab stop: the picked bot, or the first.
  const tabStop = selected && slugs.includes(selected) ? selected : slugs[0];

  const strip = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState<StripOverflow>({ left: false, right: false });
  const attach = useCallback((node: HTMLDivElement | null) => {
    strip.current = node;
    if (!node) return;
    const measure = () => {
      const left = node.scrollLeft > 1;
      const right = node.scrollLeft + node.clientWidth < node.scrollWidth - 1;
      setMore((prev) => prev.left === left && prev.right === right ? prev : { left, right });
    };
    const detachWheel = attachWheelScrollsSideways(node);
    node.addEventListener("scroll", measure, { passive: true });
    // The inner row changes size when the bots load, the strip when the pane does.
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    return () => {
      detachWheel();
      node.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, []);
  useEffect(() => {
    if (strip.current) onOverflow?.(more, strip.current);
  }, [more, onOverflow]);

  // Brings the picked bot into sight, sideways only: scrollIntoView would move the page too.
  const listed = selected !== null && slugs.includes(selected);
  const placed = useRef(false);
  useEffect(() => {
    const node = strip.current;
    const tile = node?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!listed || !node || !tile) return;
    const box = node.getBoundingClientRect();
    const face = tile.getBoundingClientRect();
    const first = !placed.current;
    placed.current = true;
    if (face.left >= box.left + FADE_PX && face.right <= box.right - FADE_PX) return;
    const still = first || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollBy({ left: face.left + face.width / 2 - box.left - box.width / 2, behavior: still ? "auto" : "smooth" });
  }, [selected, listed]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const faces = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button")];
    const at = faces.indexOf(event.target as HTMLButtonElement);
    if (at < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: faces.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    faces[next]?.focus();
  };

  const mask = onOverflow || !(more.left || more.right) ? undefined
    : `linear-gradient(to right, ${more.left ? `transparent, black ${FADE_PX}px` : "black"}, ${more.right ? `black calc(100% - ${FADE_PX}px), transparent` : "black"})`;
  const row = (
    <div
      ref={attach}
      role="group"
      aria-label="Choose a bot"
      onKeyDown={onKeyDown}
      {...dragScroll}
      style={{ maskImage: mask }}
      className="min-w-0 overflow-x-auto overscroll-x-contain scrollbar-hide px-0.5 py-1 data-dragging:cursor-grabbing data-dragging:select-none"
    >
      {/* As tall as its tiles, so the page below stays put while the bots load. */}
      <div className="flex min-h-[103px] w-max gap-2">
        {groups.length === 0 ? (
          <span className="self-center text-caption text-white/60">{emptyMessage}</span>
        ) : groups.flatMap((group) => [
          <BotGroupLabel key={`label-${group.label}`} label={group.label} />,
          ...group.bots.map((bot) => (
            <BotTile
              key={bot.slug}
              avatar={bot.avatar}
              avatarRender={bot.avatar_render}
              name={bot.name || bot.slug}
              palette={getPalette(colorMap, bot.color)}
              isSelected={selected === bot.slug}
              status={{ busy: streamingBotIds.has(bot.slug) }}
              onSelect={() => onSelect(bot.slug)}
              tabIndex={bot.slug === tabStop ? 0 : -1}
            />
          )),
        ])}
      </div>
    </div>
  );
  return onOverflow ? row
    : <div className="min-w-0 rounded-2xl border border-white/10 bg-slate-900/45 px-3 py-1.5 sm:px-4">{row}</div>;
}
