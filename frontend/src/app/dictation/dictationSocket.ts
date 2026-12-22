import { toWsUrl } from "../useBackendServerUrl";

/**
 * TASK-3800: the chat a dictation is written into. The server reads its last
 * messages so the final wording gets the same context a call has. A field
 * outside a chat has none.
 */
export type DictationChat = { botId: string; userId?: string | null; sessionId?: string | null };

/** The server's dictation socket; `pcm16` is the phone app's raw mic audio. */
export function dictationSocketUrl(backendUrl: string, chat?: DictationChat, format?: "pcm16"): string {
  const query = new URLSearchParams();
  if (format) query.set("format", format);
  if (chat?.botId) {
    query.set("bot", chat.botId);
    if (chat.userId) query.set("user", chat.userId);
    if (chat.sessionId) query.set("session", chat.sessionId);
  }
  const search = query.toString();
  return `${toWsUrl(backendUrl)}/v1/stt/dictate${search ? `?${search}` : ""}`;
}
