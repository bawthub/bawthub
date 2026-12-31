"use client";

import { useEffect } from "react";
import { notify } from "@/lib/notifications/notify";
import { usePathname } from "@/lib/routing";
import { useBots } from "@/lib/useBots";
import { isAvatarRoute } from "./avatarPane";
import { useSwitchRefusedText } from "./useSwitchRefusedText";

/** TASK-4991: on the avatar page, says why the call stayed with its bot, for as long as that holds. */
export default function SwitchRefusedToast() {
  const { bots } = useBots();
  const refused = useSwitchRefusedText(bots);
  const text = isAvatarRoute(usePathname()) ? refused : null;
  useEffect(() => {
    if (!text) return;
    const id = notify.warning(text, { dedupeKey: "call-switch-refused", durationMs: null, source: "voice" });
    return () => notify.dismiss(id);
  }, [text]);
  return null;
}
