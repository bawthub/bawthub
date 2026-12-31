import type { BotRecord } from "@/lib/useBots";
import { useVoiceCallControls } from "../voiceCallControls";
import { switchRefusedText } from "./overlayBotPick";

/** Why the call stayed with its bot after another was picked, or null. */
export function useSwitchRefusedText(bots: BotRecord[]): string | null {
  const refused = useVoiceCallControls((s) => s.switchRefused);
  const onCall = useVoiceCallControls((s) => s.controls?.botLabel ?? "");
  if (!refused) return null;
  return switchRefusedText(refused, bots.find((b) => b.slug === refused.bot)?.name ?? refused.bot, onCall);
}
