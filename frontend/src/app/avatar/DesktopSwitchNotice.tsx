"use client";

import type { BotRecord } from "@/lib/useBots";
import { useVoiceCallControls } from "../voiceCallControls";
import { DesktopNotice } from "./DesktopUpdateNotice";
import { switchRefusedText } from "./overlayBotPick";

/** TASK-4740: why the call stayed with its bot. The window shows no toasts. */
export default function DesktopSwitchNotice({ bots }: { bots: BotRecord[] }) {
  const refused = useVoiceCallControls((s) => s.switchRefused);
  const onCall = useVoiceCallControls((s) => s.controls?.botLabel ?? "");
  if (!refused) return null;
  const name = bots.find((b) => b.slug === refused.bot)?.name ?? refused.bot;
  return <DesktopNotice>{switchRefusedText(refused, name, onCall)}</DesktopNotice>;
}
