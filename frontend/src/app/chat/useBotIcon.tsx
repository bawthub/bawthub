"use client";

import { useCallback, type ReactNode } from "react";
import { getPalette } from "@/lib/botColorUtils";
import { useBots } from "@/lib/useBots";
import { BotAvatar } from "./BotAvatar";
import { useBotColors } from "./useBotColors";

export type BotIconFor = (slug: string | null | undefined) => ReactNode;

/**
 * A bot's icon by slug, for places that already print its name in their own
 * text style (a Select option's `icon`, a filter pill, a list row). Use
 * BotChip where the whole label is ours to style. Null for anything that isn't
 * a bot (a person, "all"), so mixed lists can call it on every entry.
 */
export function useBotIcon(): BotIconFor {
  const { bots } = useBots({ includeInactive: true });
  const colors = useBotColors();
  return useCallback((slug) => {
    const bot = slug ? bots.find((b) => b.slug === slug) : undefined;
    if (!bot) return null;
    // Decorative: the name is always beside it. The negative margin keeps it
    // from making a line of small text taller.
    return (
      <span aria-hidden className="-my-1 inline-flex shrink-0 align-middle">
        <BotAvatar avatar={bot.avatar} avatarRender={bot.avatar_render}
          palette={getPalette(colors, bot.display_color ?? bot.color)} size="xs" />
      </span>
    );
  }, [bots, colors]);
}
