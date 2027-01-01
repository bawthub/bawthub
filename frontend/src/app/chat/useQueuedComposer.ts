import { useCallback, useLayoutEffect, type RefObject } from "react";
import { finishQueuedEdit, keepOriginalQueued, queuedEditKey, setQueuedEditText, useQueuedEdit, useQueuedEdits } from "./queuedEdit";
import { useVoiceCallControls } from "../voiceCallControls";
import type { SendMessageOptions, SendResult } from "./stream/sendOptions";
import { getChatDraft, useChatDraft } from "./useChatUiStore";
import { discardQueuedEditFiles, retryQueuedEditUploads } from "./useQueuedEditAttachments";
import { useTextareaFallbackResize } from "./useTextareaFallbackResize";

/** The normal box is never copied, cleared or used as temporary edit storage. */
export function useQueuedComposer(bot: string, user: string | null, thread: string | null | undefined,
  ordinaryKey: string, side: boolean, field: RefObject<HTMLTextAreaElement | null>,
  send: (text?: string | null, options?: SendMessageOptions) => SendResult) {
  const queued = useQueuedEdit(bot, user ?? "");
  const edit = !side && queued && queued.phase === "editing" && (queued.sessionId || null) === (thread || null) ? queued : undefined;
  const [draft, setDraft] = useChatDraft(ordinaryKey);
  const key = queuedEditKey(bot, user ?? "");
  const id = edit?.messageId;
  const current = useCallback(() => {
    const latest = useQueuedEdits.getState().edits[key];
    return latest?.messageId === id && latest?.phase === "editing" ? latest : undefined;
  }, [key, id]);
  useLayoutEffect(() => {
    const el = field.current;
    if (!id || !el) return;
    const { controls } = useVoiceCallControls.getState();
    if (controls?.inCall && controls.callBot === bot) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    el.scrollTo?.(0, el.scrollHeight);
  }, [bot, field, id]);
  const setInputValue = useCallback((value: string) => {
    if (!id) setDraft(value);
    else if (current()) setQueuedEditText(key, value);
  }, [id, setDraft, current, key]);
  const handleSend = useCallback((text?: string | null, options?: SendMessageOptions): SendResult => {
    // Explicit overrides are commands, never a submission of the visible box.
    if (!id || text != null) return send(text, options);
    const pending = current();
    if (!pending) return false;
    if (pending.uploadBlocked) retryQueuedEditUploads(pending);
    return finishQueuedEdit(key, { afterTurn: options?.afterTurn, steerPriority: options?.steerPriority });
  }, [id, send, current, key]);
  const inputValue = edit?.text ?? draft;
  const resize = useTextareaFallbackResize(field);
  useLayoutEffect(() => {
    resize();
    const el = field.current;
    if (id && el && document.activeElement !== el) el.scrollTo?.(0, el.scrollHeight);
  }, [field, id, inputValue, resize]);
  return {
    edit, inputValue, setInputValue, handleSend,
    draftKey: id ? `queued-edit:${key}:${id}` : ordinaryKey,
    readDraft: () => id ? current()?.text ?? "" : getChatDraft(ordinaryKey),
    cancel: () => {
      const pending = current();
      if (!pending) return;
      discardQueuedEditFiles(pending);
      keepOriginalQueued(key);
    },
  };
}
