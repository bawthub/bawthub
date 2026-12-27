import { freeBotSlug } from "@/lib/botSlug";

const NONE: ReadonlySet<string> = new Set();

/**
 * Why an ID that follows the name isn't simply the name: another bot has it.
 * Null when there is nothing to explain.
 */
export function followedIdNote(
  name: string,
  slug: string,
  bots: readonly { slug: string; name?: string | null }[],
): string | null {
  const wanted = freeBotSlug(name, NONE);
  if (!slug || slug === wanted) return null;
  const holder = bots.find((bot) => bot.slug === wanted);
  if (!holder) return null;
  const typed = name.trim();
  return holder.name?.trim().toLowerCase() === typed.toLowerCase()
    ? `You already have a bot called ${holder.name?.trim()}. This one's ID will be ${slug}.`
    : `The ID ${wanted} is taken. This one's ID will be ${slug}.`;
}
