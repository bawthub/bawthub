import { joinWord } from "../dictation/dictationText";
import { getChatDraft, useChatUiStore } from "./useChatUiStore";

/** Add words to the end of a message box (`chatBoxKey`), spaced as dictation spaces them. */
export function appendToDraft(box: string, text: string): void {
  const t = text.trim();
  if (!t) return;
  const draft = getChatDraft(box);
  useChatUiStore.getState().setDraft(box, draft + joinWord(draft.slice(-1), t));
}
