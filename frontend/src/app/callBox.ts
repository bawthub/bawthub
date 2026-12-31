import { privateBoxKey } from "./chat/useChatUiStore";
import { useVoiceCallControls } from "./voiceCallControls";

/**
 * TASK-4998: the message box of the conversation the call with `bot` is in. A
 * call only ever names a private one, so its words are never saved, not even by
 * another window that is following the call.
 */
export const callBox = (bot: string): string => privateBoxKey(bot, useVoiceCallControls.getState().callThread);
