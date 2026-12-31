import { useTouchDevice } from "./viewport/useTouchDevice";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useVoiceCallControls } from "../voiceCallControls";
import AttachmentChip from "./AttachmentChip";
import { AttachedImageButton } from "./AttachedImageButton";
import type { BotColorPalette } from "./botColors";
import { useChatBubbleSizeClasses } from "./chatBubbleSize";
import type { MessageAuthor } from "./messageAuthor";
import { imageAttachments } from "./messageTypes";
import { QueuedButton, QueuedButtons } from "./QueuedButtons";
import { finishQueuedEdit, keepOriginalQueued, queuedEditKey, setQueuedEditText, useCallEditsQueued, type QueuedEdit } from "./queuedEdit";
import { UserBubbleFrame } from "./UserMessage";
import { useTextareaFallbackResize } from "./useTextareaFallbackResize";

/**
 * TASK-4093: the user's queued message, open in its own bubble at the end of
 * the chat, where it goes back into the queue. Speech in a call joins its end.
 */
export function QueuedMessageEditor({ edit, author, palette, isOutgoing }: {
  edit: QueuedEdit; author: MessageAuthor; palette: BotColorPalette | null; isOutgoing: boolean;
}) {
  const key = queuedEditKey(edit.botId, edit.userId);
  const size = useChatBubbleSizeClasses();
  const isTouchDevice = useTouchDevice();
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const resize = useTextareaFallbackResize(box);
  const shown = useRef(0);
  const inCall = useVoiceCallControls((s) => !!s.controls?.inCall && s.controls.callBot === edit.botId);
  const listening = useCallEditsQueued(edit.botId) && inCall;
  const keyword = useVoiceCallControls((s) => s.sendKeyword);
  const sending = edit.phase === "sending";
  const images = imageAttachments(edit.attachments);
  const empty = !edit.text.trim() && !edit.attachments.length;

  useEffect(() => {
    root.current?.scrollIntoView({ block: "nearest" });
    // In a call the caller is talking; a keyboard popping up would only cover the chat.
    if (inCall || !box.current) return;
    box.current.focus({ preventScroll: true });
    box.current.setSelectionRange(box.current.value.length, box.current.value.length);
    // Only when this message opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit.messageId]);

  // Grow with the words, up to the box's own limit, keeping what was just said in view.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const before = shown.current;
    resize();
    if (listening || document.activeElement !== el) el.scrollTop = el.scrollHeight;
    shown.current = el.offsetHeight;
    // A taller box must not push Send behind the composer.
    if (before && shown.current > before) root.current?.scrollIntoView({ block: "nearest" });
  }, [edit.text, listening, resize]);

  const status = sending ? "Sending…"
    : edit.unsure ? "It may already have been sent. Check the chat before sending it again."
    : listening ? `Keep talking to add to it. To finish, pause and say “${keyword}”.`
    : "Editing · not sent until you tap Send";
  return (
    <div ref={root} data-testid="queued-message-editor">
      <UserBubbleFrame author={author} palette={palette} isOutgoing={isOutgoing} hasWideContent
        below={(
          <div className="mt-1 flex justify-end text-caption">
            <QueuedButtons>
              <QueuedButton label={edit.original.trim() || edit.attachments.length ? "Keep original" : "Don't send"} onClick={() => keepOriginalQueued(key)} disabled={sending} />
              <QueuedButton tone="strong" label="Send" onClick={() => void finishQueuedEdit(key)} disabled={sending || empty} />
            </QueuedButtons>
          </div>
        )}>
        {edit.attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {images.map((attachment, i) => <AttachedImageButton key={attachment.assetId} attachment={attachment} index={i} count={images.length} />)}
            {edit.attachments.filter((a) => a.kind !== "image").map((a) => <AttachmentChip key={a.assetId} attachment={a} />)}
          </div>
        )}
        <textarea
          ref={box}
          value={edit.text}
          readOnly={sending}
          rows={2}
          aria-label="Edit your queued message"
          onChange={(e) => setQueuedEditText(key, e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); keepOriginalQueued(key); }
            else if (e.key === "Enter" && !e.shiftKey && !isTouchDevice) { e.preventDefault(); void finishQueuedEdit(key); }
          }}
          className={`block [field-sizing:content] min-h-[calc(2lh+1rem)] max-h-28 sm:max-h-48 w-[34rem] max-w-full resize-none overflow-y-auto rounded-lg bg-black/25 px-2.5 py-2 font-medium text-white ring-1 ring-white/35 outline-none focus-visible:ring-2 focus-visible:ring-white/80 [font-family:var(--font-ui)] ${size.userBody}`}
        />
        <p role="status" className="mt-1.5 text-caption text-white/85">{status}</p>
      </UserBubbleFrame>
    </div>
  );
}
