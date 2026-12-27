import { useSetSelectedBot } from "@/app/useSetSelectedBot";
import { getPalette } from "@/lib/botColorUtils";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { BotSelect } from "@/lib/bots/BotSelect";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useBots, type BotRecord } from "@/lib/useBots";

/** Whose memory this page shows, large enough that nobody takes it for a site-wide setting. */
export default function MemoryHero({ bot, slug }: { bot: BotRecord | undefined; slug: string | null }) {
  const { bots } = useBots();
  const colors = useBotColors();
  const setSelectedBot = useSetSelectedBot();
  const palette = getPalette(colors, bot?.display_color ?? bot?.color);
  const name = bot?.name ?? slug;
  return (
    <div className="@container">
      <header
        className="flex flex-wrap items-center gap-x-3.5 gap-y-3 rounded-3xl border border-[var(--border-default)] p-3.5 @xl:flex-nowrap @xl:gap-5 @xl:px-[22px] @xl:py-[18px]"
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
        <div className="w-full shrink-0 @xl:w-auto">
          <BotSelect
            bots={bots} value={slug} onChange={setSelectedBot} groupByKind size="lg" align="right"
            triggerLabel={name ? "Switch bot" : "Pick a bot"} ariaLabel={name ? "Switch bot" : "Pick a bot"} className="w-full @xl:w-auto"
          />
        </div>
      </header>
    </div>
  );
}
