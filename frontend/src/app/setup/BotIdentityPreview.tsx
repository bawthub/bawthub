import { BotAvatar } from "@/lib/bots/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import { useIdentityColorMap } from "@/lib/useIdentityColors";
import type { FirstBotDraft } from "./FirstBotPanel";

export function BotIdentityPreview({ draft }: { draft: Pick<FirstBotDraft, "avatar" | "color" | "name"> }) {
  const colors = useIdentityColorMap();
  return <div className="flex min-w-0 items-center gap-3" aria-label="Bot avatar preview">
    <BotAvatar size="hero" avatar={draft.avatar} palette={getPalette(colors, draft.color)} />
    <div className="min-w-0">
      <p className="break-words text-title font-semibold text-white/90">{draft.name || "Your bot"}</p>
      <p className="text-body text-white/60">This is how your bot will look in chat.</p>
    </div>
  </div>;
}
