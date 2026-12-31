"use client";

import type { BotRecord } from "@/lib/useBots";
import { DesktopNotice } from "./DesktopUpdateNotice";
import { useSwitchRefusedText } from "./useSwitchRefusedText";

/** TASK-4740: why the call stayed with its bot. The window shows no toasts. */
export default function DesktopSwitchNotice({ bots }: { bots: BotRecord[] }) {
  const text = useSwitchRefusedText(bots);
  return text ? <DesktopNotice>{text}</DesktopNotice> : null;
}
