import { useNavigate } from "react-router-dom";
import { useBots } from "@/lib/useBots";
import { getChatDraft } from "./useChatUiStore";

/** Opens the new-schedule form with `message`, or the draft without one. The draft is
 *  read only at click time: scheduling must not subscribe the composer's menu to every keystroke. */
export function useScheduleShortcut(bot: string, user: string | null, draftKey: string) {
  const navigate = useNavigate();
  const { bots } = useBots();
  return (message = "") => {
    if (!bot || !user) return;
    navigate("/ops/schedules?mode=new", {
      state: { scheduleSeed: { user, bot_id: bot, prompt: message || getChatDraft(draftKey), requested_model: bots.find((item) => item.slug === bot)?.default_model ?? null } },
    });
    // Never clear, send, or mutate the original text/attachment draft.
  };
}
