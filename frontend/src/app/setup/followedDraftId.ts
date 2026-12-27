import { freeBotSlug } from "@/lib/botSlug";
import type { FirstBotDraft } from "./FirstBotPanel";

/**
 * The draft with the ID its bot would get now. An ID that follows the name is
 * worked out from the current bot list every time, never kept, because the list
 * can load after the name was typed. `pendingSlug` is the bot an unfinished
 * attempt may have saved: trying again must reach that bot, not make a second.
 */
export function withFollowedId(
  draft: FirstBotDraft,
  bots: readonly { slug: string }[],
  pendingSlug: string | null,
): FirstBotDraft {
  if (draft.slugTouched) return draft;
  const used = new Set(bots.map((bot) => bot.slug).filter((slug) => slug !== pendingSlug));
  return { ...draft, slug: freeBotSlug(draft.name, used) };
}
