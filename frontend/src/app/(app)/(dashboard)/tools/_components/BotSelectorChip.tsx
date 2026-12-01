"use client";

import { BotSelect } from "@/app/chat/BotSelect";
import { useSetSelectedBot } from "@/app/useSetSelectedBot";
import { useAppStore } from "@/app/useAppStore";
import { useBots } from "@/lib/useBots";

/**
 * Compact bot selector chip for PageHeader contextChips.
 *
 * Thin wrapper over the shared <BotSelect> glassy dropdown — shows the current
 * bot and switches which bot's data the page is viewing, grouped into Chatbots
 * / Agents. All dropdown look/behavior lives in BotSelect.
 */
export default function BotSelectorChip({ value, onChange, includeInactive = false }: {
  value?: string; onChange?: (botId: string) => void; includeInactive?: boolean;
} = {}) {
  const selectedBot = useAppStore((s) => s.selectedBot);
  const setSelectedBot = useSetSelectedBot();
  const { bots } = useBots({ includeInactive });

  return (
    <BotSelect
      bots={bots}
      value={value ?? selectedBot}
      onChange={onChange ?? setSelectedBot}
      groupByKind
      placeholder="No bot"
      ariaLabel="Switch bot"
      className="rounded-full"
    />
  );
}
