import { getPalette } from "@/lib/botColorUtils";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { useBotColors } from "@/lib/bots/useBotColors";
import type { BotRecord } from "@/lib/useBots";

/** Whose memory this page shows, large enough that nobody takes it for a site-wide setting. */
export default function MemoryHero({ bot, slug }: { bot: BotRecord | undefined; slug: string | null }) {
  const colors = useBotColors();
  const palette = getPalette(colors, bot?.display_color ?? bot?.color);
  const name = bot?.name ?? slug;
  return (
    <div className="@container">
      <header
        className="flex items-center gap-3.5 rounded-3xl border border-[var(--border-default)] p-3.5 @xl:gap-5 @xl:px-[22px] @xl:py-[18px]"
        style={{
          background: `linear-gradient(100deg, color-mix(in srgb, ${palette?.hex ?? "#64748b"} 20%, transparent), rgb(15 23 42 / .9) 46%, rgb(2 6 23 / .92))`,
        }}
      >
        {name ? (
          <div aria-hidden className="shrink-0 [zoom:1.125] @xl:[zoom:1.375]">
            <BotAvatar avatar={bot?.avatar} avatarRender={bot?.avatar_render} palette={palette} size="hero" />
          </div>
        ) : null}
        <div className="min-w-0 flex-1">
          <h1 className="text-display font-semibold leading-[1.12] tracking-[-.01em] text-white [overflow-wrap:anywhere]">
            {name ? `${name}’s memory` : "Memory"}
          </h1>
          <p className="mt-1 text-body text-white/70 @xl:mt-1.5 @xl:text-reading">
            {name ? `This page is only about ${name}. Every bot keeps its own memory.` : "Every bot keeps its own memory. Pick one to see it."}
          </p>
        </div>
      </header>
    </div>
  );
}
