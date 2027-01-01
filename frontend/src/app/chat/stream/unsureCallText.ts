import { notify } from "@/lib/notifications/notify";
import { useVoiceCallControls } from "../../voiceCallControls";
import { useChatStore } from "../useChatStore";
import { getChatDraft } from "../useChatUiStore";

/**
 * For text about to be typed into a call: what to do if the call can't say
 * whether it got in (TASK-4902). It goes back in the message box with a
 * warning, unless it reached the chat after all or the call's own unsent words
 * still hold it, which are sent or put in the box by themselves.
 */
export function takeBackUnsure(botId: string, box: string, text: string, restore: (text: string) => void): () => void {
  const copies = () => (useChatStore.getState().bots[botId]?.messages ?? [])
    .filter((m) => m.role === "user" && m.content.trim() === text).map((m) => m.id);
  const before = new Set(copies());
  return () => {
    if (copies().some((id) => !before.has(id))) return;
    // The call joins phrases with whitespace. Don't count “no” in “not” as a copy.
    const holds = (value: string) => ` ${value.replace(/\s/g, " ")} `.includes(` ${text.replace(/\s/g, " ")} `);
    if (holds(useVoiceCallControls.getState().liveUserText) || holds(getChatDraft(box))) return;
    restore(text);
    notify.warning("Your message may already have been sent. It's back in the message box; check the chat before sending it again.", { source: "voice" });
  };
}
