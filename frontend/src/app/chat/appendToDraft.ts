import { joinWord } from "../dictation/dictationText";
import { getChatDraft, useChatUiStore } from "./useChatUiStore";

/** Add words to the end of a bot's message box, spaced as dictation spaces them. */
export function appendToDraft(bot: string, text: string): void {
  const t = text.trim();
  if (!t) return;
  const draft = getChatDraft(bot);
  useChatUiStore.getState().setDraft(bot, draft + joinWord(draft.slice(-1), t));
}
