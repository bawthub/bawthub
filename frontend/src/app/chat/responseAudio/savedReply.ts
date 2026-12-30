import { useLayoutEffect } from "react";
import type { Message } from "../messageTypes";
import { LIVE_REPLY, liveReplyKey } from "./responseAudioInfo";
import { adoptSavedReply, useResponseAudio } from "./responseAudioStore";

/** The saved row on screen of the reply spoken under `key`. */
export function savedReplyFor(
  messages: readonly Pick<Message, "id" | "role" | "replyToMessageId">[], key: string, savedId?: string,
): string | undefined {
  return messages.findLast((m) => m.role === "assistant" && !!m.id
    && (savedId ? m.id === savedId : liveReplyKey(m.replyToMessageId) === key))?.id;
}

/** The saved reply replaces the live one: hand its speech over before paint. */
export function useAdoptSavedReply(messages: readonly Message[]): void {
  const held = useResponseAudio((s) => [...new Set([s.liveMessageId, s.keptId, s.activeId])]
    .filter((id) => id?.startsWith(LIVE_REPLY)).join("\n"));
  const savedIds = useResponseAudio((s) => s.savedIds);
  useLayoutEffect(() => {
    for (const key of held ? held.split("\n") : []) {
      const id = savedReplyFor(messages, key, savedIds[key]);
      if (id) adoptSavedReply(key, id);
    }
  }, [held, messages, savedIds]);
}
