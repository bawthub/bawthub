"use client";

import { useMemo } from "react";
import { isAgentBot, useBots } from "@/lib/useBots";
import { useBotColors } from "@/app/chat/useBotColors";
import { useStreamingBotIds } from "@/app/chat/stream/useStreamingBotIds";
import { getPalette } from "@/lib/botColorUtils";
import { sortBySavedOrder, useBotOrder } from "@/lib/botOrder";
import { BotTile } from "@/app/_components/BotTile";
import { wheelScrollsSidewaysRef } from "@/lib/ui/wheelScrollsSideways";

interface BotSelectorProps {
  selectedSlug: string;
  onSelect: (slug: string) => void;
  disabled?: boolean;
}

export default function BotSelector({ selectedSlug, onSelect, disabled }: BotSelectorProps) {
  const { bots } = useBots();
  const colorMap = useBotColors();
  // Real-time "working right now" signal — the SAME source the bot rail
  // (FloatingBotList) uses, so the tile's status dot never drifts from the
  // sidebar. Merges local HTTP streams + refresh-hydration + SSE
  // turn_start/turn_complete, covering turns started by any client/page.
  const streamingBotIds = useStreamingBotIds();
  const botOrder = useBotOrder();

  // Same relative order the botbar uses: sort the full roster by the saved
  // order, then keep the agents.
  const agents = useMemo(
    () =>
      sortBySavedOrder(bots, botOrder).filter(isAgentBot),
    [bots, botOrder],
  );

  if (bots.length === 0) return null;

  if (agents.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-2.5 py-2 text-caption text-white/35">
        No agent bots available.
      </div>
    );
  }

  return (
    <div ref={wheelScrollsSidewaysRef} className="flex gap-2 overflow-x-auto scrollbar-hide px-0.5 py-1.5">
        {agents.map((bot) => (
          <BotTile
            key={bot.slug}
            avatar={bot.avatar}
            avatarRender={bot.avatar_render}
            name={bot.name || bot.slug}
            palette={getPalette(colorMap, bot.color)}
            isSelected={selectedSlug === bot.slug}
            disabled={!!disabled}
            status={{ busy: streamingBotIds.has(bot.slug) }}
            onSelect={() => onSelect(bot.slug)}
          />
        ))}
    </div>
  );
}
