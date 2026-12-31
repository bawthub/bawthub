"use client";

import { useCallback, type ReactNode, type RefObject } from "react";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { notify } from "@/lib/notifications/notify";
import { useChatDraftSetter } from "../useChatUiStore";
import { useSavedAttachments } from "../savedAttachments";
import { useImageAttachments } from "../useImageAttachments";
import { laneKey, startSide } from "./sideChatStore";
import { SideChatStrip } from "./SideChatStrip";
import { useSideChat } from "./useSideChat";

/**
 * Everything a chat pane needs to write to Main or its side chat (TASK-3888).
 * `imageAttach` is Main's; attaching and dropping follow the chat being
 * written to. An opened past conversation (`enabled` false) has no side.
 */
export function useSideComposer({ botId, userId, enabled, imageAttach, textareaRef }: {
  botId: string;
  userId: string;
  enabled: boolean;
  imageAttach: ReturnType<typeof useImageAttachments>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const view = useSideChat(botId, userId || null, enabled);
  const sideKey = laneKey(botId, "side");
  const sideImageAttach = useImageAttachments(sideKey, { allowFiles: true });
  useSavedAttachments(botId && sideKey, userId);
  const setInputValue = useChatDraftSetter(sideKey);
  const onSide = view.lane === "side";
  /** False when it didn't start; the reason has been shown. */
  const start = useCallback(async (): Promise<boolean> => {
    if (!botId || !userId) return false;
    return startSide(botId, userId)
      .then(() => { requestAnimationFrame(() => textareaRef.current?.focus()); return true; })
      .catch((error: unknown) => {
        if (!serverErrorAlreadyShown(error)) notify.error(`Couldn't start a side chat. ${error instanceof Error ? error.message : ""}`.trim(), { dedupeKey: `side-start:${botId}` });
        return false;
      });
  }, [botId, userId, textareaRef]);
  const strip: ReactNode = view.active && userId
    ? <SideChatStrip key={botId} botId={botId} userId={userId} view={view} textareaRef={textareaRef} /> : null;
  return {
    view, onSide, start, strip,
    imageAttach: onSide ? sideImageAttach : imageAttach,
    /** The side's own sender inputs, for useChatSenders. */
    sender: { sessionId: view.side?.session_id ?? null, imageAttach: sideImageAttach, setInputValue },
  };
}
