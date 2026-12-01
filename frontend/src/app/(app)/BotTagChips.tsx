import type { BotTag } from "@/app/tools/api";
import { useBotTagCatalog } from "@/app/tools/useBotTagCatalog";
import { tagTone } from "@/lib/botTagColors";
import { knownTags, type TaggedBot } from "@/lib/botTags";

type CatalogEntry = Pick<BotTag, "slug" | "kind" | "color">;

/**
 * TASK-1925: the bot's assigned tags as compact read-only chips in the bot-bar
 * popup. Renders nothing when the bot has no tags or they are unreadable.
 * TASK-1971: each chip is colored (`tagTone`); grant tags keep the editor's gold.
 * `catalog` supplies chosen colors; without it every tag still gets its automatic one.
 */
export function BotTagChips({ bot, catalog }: { bot: TaggedBot; catalog?: readonly CatalogEntry[] | null }) {
  const tags = knownTags(bot);
  if (!tags || tags.length === 0) return null;
  const bySlug = new Map((catalog ?? []).map((entry) => [entry.slug, entry]));
  return (
    <ul aria-label="Tags" className="mt-1 flex flex-wrap gap-1" data-bot-tags>
      {tags.map((tag) => {
        const tone = tagTone(tag, bySlug.get(tag));
        return (
          <li
            key={tag}
            className={`max-w-full truncate rounded border px-1.5 text-caption leading-[1.4] ${
              tone.grant ? "grant-gold-panel" : tone.className
            }`}
            title={tag}
          >
            {tone.grant ? <span className="grant-gold-text font-semibold">{tag}</span> : tag}
          </li>
        );
      })}
    </ul>
  );
}

/** The popup's chips with the shared (cached) tag catalog for chosen colors. */
export function CatalogBotTagChips({ bot }: { bot: TaggedBot }) {
  const tags = knownTags(bot);
  const catalog = useBotTagCatalog({ enabled: !!tags && tags.length > 0 });
  return <BotTagChips bot={bot} catalog={catalog.data} />;
}
