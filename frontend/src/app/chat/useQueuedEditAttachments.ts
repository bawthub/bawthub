/**
 * TASK-4902: attachments of a queued message that is open for editing.
 *
 * New files wait in a box of their own, never the ordinary draft's, and join
 * `edit.attachments` once uploaded, in the order they were added. So that box
 * holds only files still uploading or failed, and `edit.uploadBlocked` is true
 * while it holds any. Its files are saved like any unsent attachment, so a
 * reload carries on where it stopped. Uploads don't need the chat on screen.
 */
import { useEffect, useMemo } from "react";
import { PRIVATE_TARGET, type ChatUploadResult } from "@/lib/uploads";
import { localPreviewFor } from "./localAttachmentPreview";
import type { MessageAttachment } from "./messageTypes";
import { queuedEditKey, useQueuedEdits, type QueuedEdit } from "./queuedEdit";
import { savedAttachmentsRestored, useSavedAttachments } from "./savedAttachments";
import { chatBoxKey, useChatUiStore } from "./useChatUiStore";
import {
  releaseAttachments, uploadAttachmentsForSend, uploadResultToAttachment, useImageAttachments,
  type AttachmentHost, type ImageAttachment,
} from "./useImageAttachments";

type Attachments = ReturnType<typeof useImageAttachments>;
type EditId = Pick<QueuedEdit, "botId" | "userId" | "sessionId" | "messageId">;

const NO_PRIVATE_FILES = "You can't add files while editing a message in a private chat.";

const boxKeyOf = ({ botId, sessionId, messageId }: EditId) => `${chatBoxKey(botId, sessionId)}#edit:${messageId}`;
const boxOf = (key: string) => useChatUiStore.getState().byBot[key]?.images ?? [];
const setBox = (key: string, update: (box: ImageAttachment[]) => ImageAttachment[]) => useChatUiStore.getState().setImages(key, update);

/** The edit as it is now, or undefined once it closed. */
function live(id: EditId): QueuedEdit | undefined {
  const edit = useQueuedEdits.getState().edits[queuedEditKey(id.botId, id.userId)];
  return edit?.messageId === id.messageId ? edit : undefined;
}
const patch = (id: EditId, change: Partial<QueuedEdit>) => useQueuedEdits.getState().patch(queuedEditKey(id.botId, id.userId), change);

const uploading = new Set<string>();
/** Uploaded, but a file added before it isn't yet. */
const uploaded = new Map<string, ChatUploadResult>();
/** How many adds are still reading their files, by box. */
const reading = new Map<string, number>();
/** Boxes this window blocked sending for. Another window's block isn't ours to lift. */
const blockedHere = new Set<string>();

function syncBlocked(id: EditId): void {
  const edit = live(id);
  const key = boxKeyOf(id);
  if (!edit) return;
  if (boxOf(key).length > 0 || (reading.get(key) ?? 0) > 0) {
    blockedHere.add(key);
    if (!edit.uploadBlocked) patch(id, { uploadBlocked: true });
  } else if (blockedHere.delete(key) && edit.uploadBlocked) patch(id, { uploadBlocked: false });
}

async function upload(id: EditId, img: ImageAttachment): Promise<void> {
  const key = boxKeyOf(id);
  uploading.add(img.id);
  const { results: [result], failed: [failed] } = await uploadAttachmentsForSend([img], {
    source: "chat_upload", targetBot: id.botId, sessionId: id.sessionId, entityId: id.userId,
  });
  uploading.delete(img.id);
  if (!boxOf(key).some((there) => there.id === img.id)) return; // removed meanwhile
  if (result) uploaded.set(img.id, result);
  else {
    const uploadError = failed.uploadError === PRIVATE_TARGET ? NO_PRIVATE_FILES : failed.uploadError;
    setBox(key, (box) => box.map((there) => (there.id === img.id ? { ...there, uploadError } : there)));
  }
  advance(id);
}

/** Start what isn't uploading yet, and attach what is ready. A failed file holds nothing up. */
function advance(id: EditId): void {
  syncBlocked(id);
  const edit = live(id);
  // While it is being taken back, the server's list still replaces this one.
  if (edit?.phase !== "editing") return;
  const key = boxKeyOf(id);
  const waiting = boxOf(key).filter((img) => !img.uploadError);
  for (const img of waiting) if (!uploading.has(img.id) && !uploaded.has(img.id)) void upload(id, img);
  const firstUnready = waiting.findIndex((img) => !uploaded.has(img.id));
  const ready = firstUnready < 0 ? waiting : waiting.slice(0, firstUnready);
  if (ready.length === 0) return;
  const attachments = [...edit.attachments];
  for (const img of ready) {
    const next = uploadResultToAttachment(uploaded.get(img.id)!);
    if (!attachments.some((there) => there.assetId === next.assetId)) attachments.push(next);
  }
  // The edit first: a reload in between uploads the same file again, which the server recognises.
  patch(id, { attachments });
  const done = new Set(ready.map((img) => img.id));
  setBox(key, (box) => box.filter((img) => !done.has(img.id)));
  for (const imgId of done) uploaded.delete(imgId);
  releaseAttachments(ready);
  syncBlocked(id);
}

function emptyBox(key: string): void {
  const left = boxOf(key);
  useChatUiStore.getState().clearBox(key);
  for (const img of left) uploaded.delete(img.id);
  releaseAttachments(left);
}

/** The edit closed. Files added to one that was never opened go to the message box. */
function settleClosed(edit: QueuedEdit): void {
  const key = boxKeyOf(edit);
  blockedHere.delete(key);
  const left = boxOf(key);
  if (edit.phase === "holding" && left.length > 0) {
    setBox(key, () => []); // first, so the saved copy moves instead of going
    setBox(chatBoxKey(edit.botId, edit.sessionId), (box) => [...box, ...left]);
  }
  emptyBox(key);
}

let watching = false;
function watchCloses(): void {
  if (watching) return;
  watching = true;
  useQueuedEdits.subscribe((state, prev) => {
    if (state.edits === prev.edits) return;
    for (const [key, edit] of Object.entries(prev.edits)) if (state.edits[key]?.messageId !== edit.messageId) settleClosed(edit);
  });
}

/** Try every failed file of this edit again. */
export function retryQueuedEditUploads(edit: EditId): void {
  setBox(boxKeyOf(edit), (box) => (box.some((img) => img.uploadError) ? box.map((img) => ({ ...img, uploadError: undefined })) : box));
  advance(edit);
}

/** Cancel: drop the files that haven't joined the message. Call it before the original goes back. */
export function discardQueuedEditFiles(edit: EditId): void {
  emptyBox(boxKeyOf(edit));
  syncBlocked(edit);
}

/** An uploaded attachment as the preview strip shows it. */
function asPreview(a: MessageAttachment, id: string): ImageAttachment {
  const name = a.filename ?? (a.kind === "image" ? "Picture" : "File");
  return {
    id, kind: a.kind, file: new File([], name, { type: a.mimeType }), sizeBytes: a.sizeBytes ?? 0, dataUrl: "",
    previewUrl: a.kind === "image" ? localPreviewFor(a.assetId) ?? a.urls.preview ?? a.urls.original : "",
  };
}

/** One tile per attachment; the same asset twice gets two ids. */
function previewsOf(attachments: readonly MessageAttachment[]): { tile: ImageAttachment; attachment: MessageAttachment }[] {
  const seen = new Map<string, number>();
  return attachments.map((attachment) => {
    const n = seen.get(attachment.assetId) ?? 0;
    seen.set(attachment.assetId, n + 1);
    return { tile: asPreview(attachment, `asset:${attachment.assetId}:${n}`), attachment };
  });
}

const NONE: MessageAttachment[] = [];

/** The composer's attachments: the open edit's while there is one, else `ordinary` as it is. */
export function useQueuedEditAttachments(edit: QueuedEdit | undefined, ordinary: Attachments, isPrivate: boolean): Attachments {
  const { botId = "", userId = "", sessionId = null, messageId = "", phase } = edit ?? {};
  const id = useMemo<EditId>(() => ({ botId, userId, sessionId, messageId }), [botId, userId, sessionId, messageId]);
  const key = messageId ? boxKeyOf(id) : "";

  const host = useMemo<AttachmentHost>(() => ({
    refusal: () => {
      const now = live(id);
      if (!now || now.phase === "sending") return "";
      return isPrivate ? NO_PRIVATE_FILES : null;
    },
    alreadyAttached: () => live(id)?.attachments.length ?? 0,
    onReading: (change) => {
      const boxKey = boxKeyOf(id);
      const left = (reading.get(boxKey) ?? 0) + change;
      if (left > 0) reading.set(boxKey, left);
      else reading.delete(boxKey);
      syncBlocked(id);
    },
  }), [id, isPrivate]);
  const box = useImageAttachments(key, { allowFiles: true, host });
  useSavedAttachments(key, userId, { threadId: sessionId, isPrivate });

  useEffect(() => {
    if (!key) return;
    watchCloses();
    // A block left by a reload lifts only once its files had the chance to come back.
    void savedAttachmentsRestored(key).then(() => {
      if (!live(id)) return;
      blockedHere.add(key);
      syncBlocked(id);
    });
  }, [key, id]);
  useEffect(() => { if (key) advance(id); }, [key, id, phase, box.images]);

  const attached = edit?.attachments ?? NONE;
  const previews = useMemo(() => previewsOf(attached), [attached]);

  return useMemo<Attachments>(() => {
    if (!key) return ordinary;
    const images = [...previews.map(({ tile }) => tile), ...box.images];
    const own = {
      images,
      hasImages: images.length > 0,
      // The edit sends its own `attachments`, so a send has nothing to take here.
      takeImages: () => [],
      putBack: ordinary.putBack,
      releaseImages: ordinary.releaseImages,
    };
    // Already on its way: what is added now belongs to the next message.
    if (phase === "sending") return { ...ordinary, ...own, removeImage: () => {}, clearImages: () => {} };
    return {
      ...box,
      ...own,
      removeImage: (imageId) => {
        const gone = previews.find(({ tile }) => tile.id === imageId)?.attachment;
        if (!gone) return box.removeImage(imageId);
        const now = live(id);
        if (now?.phase === "editing") patch(id, { attachments: now.attachments.filter((a) => a !== gone) });
      },
      clearImages: () => {
        emptyBox(key);
        if (live(id)?.phase === "editing") patch(id, { attachments: [] });
      },
    };
  }, [key, id, phase, ordinary, box, previews]);
}
