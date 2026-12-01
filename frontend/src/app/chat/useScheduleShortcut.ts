import { useNavigate } from "react-router-dom";
import { useBots } from "@/lib/useBots";
import { getChatDraft } from "./useChatUiStore";

/** Read only at click time: scheduling must not subscribe the settings menu to every keystroke. */
export function useScheduleShortcut(bot: string, user: string | null, close: () => void) {
  const navigate = useNavigate();
  const { bots } = useBots();
  return () => {
    if (!bot || !user) return;
    close();
    navigate("/ops/schedules?mode=new", {
      state: { scheduleSeed: { user, bot_id: bot, prompt: getChatDraft(bot), requested_model: bots.find((item) => item.slug === bot)?.default_model ?? null } },
    });
    // Never clear, send, or mutate the original text/attachment draft.
  };
}
