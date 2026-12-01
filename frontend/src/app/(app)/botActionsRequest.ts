import type { BotSlug } from "@/lib/botSlug";

export const BOT_ACTIONS_REQUEST = "app:bot-actions-request";

export interface BotActionsRequest {
  slug: BotSlug;
  anchor: { left: number; top: number; right: number; bottom: number; width: number; height: number };
}

/**
 * Who answers a request, so exactly one card opens. A bot the rail renders
 * answers it from its rail item. A known bot the rail doesn't render (hidden,
 * or any bot while prefs load) is summoned by the list as a detached item,
 * which never answers requests itself. An unknown bot gets nothing.
 */
export function botActionsReceiver(
  slug: string,
  renderedSlugs: ReadonlySet<string>,
  knownSlugs: ReadonlySet<string>,
): "rail" | "summon" | "none" {
  if (renderedSlugs.has(slug)) return "rail";
  return knownSlugs.has(slug) ? "summon" : "none";
}

/**
 * Open the shared botbar action card at an avatar outside the rail.
 * Returns whether a receiver opened it (receivers call preventDefault), so a
 * caller can keep the native context menu when no bot list is mounted.
 */
export function requestBotActions(slug: BotSlug, element: HTMLElement): boolean {
  const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
  const event = new CustomEvent<BotActionsRequest>(BOT_ACTIONS_REQUEST, {
    cancelable: true,
    detail: { slug, anchor: { left, top, right, bottom, width, height } },
  });
  return !window.dispatchEvent(event);
}
