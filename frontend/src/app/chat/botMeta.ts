import { isAgentBot } from "@/lib/useBots";

interface ChatBotRecord {
  name?: string | null;
  color?: string | null;
  agent_backend?: string | null;
}

export function chatBotMeta(bot: ChatBotRecord | null | undefined) {
  return {
    botName: bot?.name ?? "",
    botColor: bot?.color ?? null,
    isAgentBot: isAgentBot(bot),
  };
}
