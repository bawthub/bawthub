import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { useBots } from "@/lib/useBots";

export function RoutingBotLabel({ botId }: { botId: string }) {
  const { bots } = useBots();
  const colors = useBotColors();
  const bot = bots.find((item) => item.slug === botId);
  return <BotChip name={bot?.name ?? botId} avatar={bot?.avatar} avatarRender={bot?.avatar_render}
    palette={bot ? getPalette(colors, bot.color) : null} variant="plain" size="md" />;
}
