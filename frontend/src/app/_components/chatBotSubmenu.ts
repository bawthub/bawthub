import type { ReactNode } from "react";
import type { ResolvedMainMenuItem } from "@/lib/navigation/types";
import type { NavSubmenu } from "./NavSectionMenu";

type SubmenuBot = { slug: string; name?: string | null };

/** The bot slug of a `/chat/<slug>` path, or null elsewhere. */
export function chatSlugFromPath(pathname: string): string | null {
  if (!pathname.startsWith("/chat/")) return null;
  const segment = pathname.slice("/chat/".length).split("/")[0] ?? "";
  if (!segment) return null;
  try { return decodeURIComponent(segment); } catch { return segment; }
}

/**
 * Chat › Conversation › a bot (TASK-2397): only the chat page gets a submenu,
 * listing the given bots in the order passed (the rail's order).
 */
export function chatBotSubmenu<B extends SubmenuBot>(
  page: Pick<ResolvedMainMenuItem, "destinationKey" | "label">,
  bots: readonly B[],
  currentSlug: string | null,
  iconFor: (bot: B) => ReactNode,
  onSelect: (slug: string) => void,
): NavSubmenu | null {
  if (page.destinationKey !== "chat") return null;
  return {
    label: `${page.label} with a bot`,
    entries: bots.map((bot) => ({
      key: bot.slug,
      label: bot.name || bot.slug,
      href: `/chat/${encodeURIComponent(bot.slug)}`,
      icon: iconFor(bot),
      current: currentSlug === bot.slug,
      onSelect: () => onSelect(bot.slug),
    })),
  };
}
