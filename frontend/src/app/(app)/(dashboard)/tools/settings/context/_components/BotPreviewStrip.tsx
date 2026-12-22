"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { isAgentBot, useBots } from "@/lib/useBots";
import { BotGroupLabel, BotTile } from "@/app/_components/BotTile";
import InfoTip from "@/app/_components/InfoTip";
import { useBotColors } from "@/app/chat/useBotColors";
import { useStreamingBotIds } from "@/app/chat/stream/useStreamingBotIds";
import { getPalette } from "@/lib/botColorUtils";
import { sortBySavedOrder, useBotOrder } from "@/lib/botOrder";
import { attachWheelScrollsSideways } from "@/lib/ui/wheelScrollsSideways";

const ARROW = "touch-hit flex h-11 w-9 items-center justify-center rounded-lg text-white/75 transition hover:bg-white/10 hover:text-white disabled:pointer-events-none disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-cyan-300 @[526px]:h-8 @[526px]:border @[526px]:border-white/10";

/** Every bot in one sideways strip; picking one opens its live /new preview. */
export default function BotPreviewStrip({ selected, onSelect }: { selected: string | null; onSelect: (slug: string) => void }) {
  const { bots } = useBots();
  const colorMap = useBotColors();
  const streamingBotIds = useStreamingBotIds();
  const botOrder = useBotOrder();
  // Chat bots first, then agents, each in saved order with its CHAT / AGENTS label.
  const botGroups = useMemo(() => {
    const ordered = sortBySavedOrder(bots, botOrder);
    return [
      { label: "Chat", bots: ordered.filter((b) => !isAgentBot(b)) },
      { label: "Agents", bots: ordered.filter(isAgentBot) },
    ].filter((g) => g.bots.length > 0);
  }, [bots, botOrder]);

  const strip = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState({ left: false, right: false });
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
  const page = (direction: 1 | -1) => {
    const node = strip.current;
    node?.scrollBy({ left: direction * node.clientWidth * 0.8, behavior: "smooth" });
  };

  return (
    <section className="@container rounded-2xl border border-white/10 bg-white/[0.02] px-3 pb-2 pt-1.5">
      <div className="flex min-h-11 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          <h2 className="text-body font-medium text-white/85">Preview a bot&apos;s /new context</h2>
          <InfoTip label="About the bot preview" roomy text="The exact payload — budget, summaries, recent messages — a fresh session would receive. Pick a bot to see it and edit its overrides." />
        </div>
        {more.left || more.right ? (
          <div className="flex shrink-0 gap-2">
            <button type="button" aria-label="Previous bots" disabled={!more.left} onClick={() => page(-1)} className={ARROW}><ChevronLeft className="h-4 w-4" /></button>
            <button type="button" aria-label="Next bots" disabled={!more.right} onClick={() => page(1)} className={ARROW}><ChevronRight className="h-4 w-4" /></button>
          </div>
        ) : null}
      </div>
      <div ref={attach} className="overflow-x-auto scrollbar-hide px-0.5 py-1">
        <div className="flex w-max gap-2">
          {botGroups.length === 0 ? (
            <span className="text-caption text-white/60">Loading bots…</span>
          ) : (
            botGroups.flatMap((group) => [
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
                />
              )),
            ])
          )}
        </div>
      </div>
    </section>
  );
}
