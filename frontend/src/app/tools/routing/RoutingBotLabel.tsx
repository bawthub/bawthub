import { BotChip } from "@/app/chat/BotChip";
import { useBotColors } from "@/app/chat/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { useBots } from "@/lib/useBots";

export function RoutingBotLabel({ botId }: { botId: string }) {
  const { bots } = useBots();
  const colors = useBotColors();
  const bot = bots.find((item) => item.slug === botId);
  return <BotChip name={bot?.name ?? botId} avatar={bot?.avatar} avatarRender={bot?.avatar_render}
    palette={bot ? getPalette(colors, bot.color) : null} variant="plain" size="md" />;
}
