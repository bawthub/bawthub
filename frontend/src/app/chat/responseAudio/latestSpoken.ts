import { useLayoutEffect } from "react";
import type { Message } from "../messageTypes";
import { awaitsFirstSound, LIVE_REPLY, liveReplyKey } from "./responseAudioInfo";
import { adoptSavedReply, useResponseAudio } from "./responseAudioStore";

type AudioState = Pick<
  ReturnType<typeof useResponseAudio.getState>,
  "byId" | "liveActive" | "liveMessageId" | "liveCapturedSec" | "keptId" | "spokenSinceKept"
>;

/**
 * TASK-3786: the one reply in this chat that keeps its audio bar: the one being
 * spoken, else the last one spoken in this tab, else the newest with saved
 * audio. A newer reply that wasn't spoken, or is being spoken on another page
 * and isn't saved yet, doesn't take the bar away. A reply
 * still being written is named by its live key.
 */
export function latestSpokenId(
  messages: readonly Pick<Message, "id" | "role" | "responseAudio">[],
  s: AudioState,
  hasMoreNewer: boolean,
): string | null {
  const here = (id: string | null) => !!id && messages.some((m) => m.id === id || liveReplyKey(m.id) === id);
  if (s.liveActive && here(s.liveMessageId) && !awaitsFirstSound(s, s.liveMessageId)) return s.liveMessageId;
  const keptHere = here(s.keptId);
  if (keptHere && !s.spokenSinceKept.length) return s.keptId;
  if (!hasMoreNewer) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m.role !== "assistant" || !m.id) continue;
      if (keptHere && !s.spokenSinceKept.includes(m.id)) continue;
      if (s.byId[m.id]?.available || m.responseAudio?.available) return m.id;
    }
  }
  return keptHere ? s.keptId : null;
}

/** The saved row on screen of the reply spoken under `key`. */
export function savedReplyFor(
  messages: readonly Pick<Message, "id" | "role" | "replyToMessageId">[], key: string, savedId?: string,
): string | undefined {
  return messages.findLast((m) => m.role === "assistant" && !!m.id
    && (savedId ? m.id === savedId : liveReplyKey(m.replyToMessageId) === key))?.id;
}

export function useLatestSpokenId(messages: readonly Message[], hasMoreNewer: boolean): string | null {
  // The saved reply replaces the live one: hand its speech over before paint.
  const held = useResponseAudio((s) => [...new Set([s.liveMessageId, s.keptId, s.activeId])]
    .filter((id) => id?.startsWith(LIVE_REPLY)).join("\n"));
  const savedIds = useResponseAudio((s) => s.savedIds);
  useLayoutEffect(() => {
    for (const key of held ? held.split("\n") : []) {
      const id = savedReplyFor(messages, key, savedIds[key]);
      if (id) adoptSavedReply(key, id);
    }
  }, [held, messages, savedIds]);
  return useResponseAudio((s) => latestSpokenId(messages, s, hasMoreNewer));
}
