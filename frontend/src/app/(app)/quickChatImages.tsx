"use client";

/** Quick reply's pictures (TASK-3787): the main chat's upload and thumbnails, for one send. */
import { useState } from "react";
import { isAgentBot, type BotRecord } from "@/lib/useBots";
import { PRIVATE_TARGET } from "@/lib/uploads";
import { AttachedImageButton } from "../chat/AttachedImageButton";
import AttachmentChip from "../chat/AttachmentChip";
import ImageLightbox from "../chat/ImageLightbox";
import { imageAttachments, type Message, type MessageAttachment } from "../chat/messageTypes";
import type { StreamMessage } from "../chat/stream/streamTypes";
import { buildInlineParts, inlineChips, sendsInlineAttachments } from "../chat/stream/privateAttachments";
import { uploadAttachmentsForSend, uploadResultToAttachment, type ImageAttachment } from "../chat/useImageAttachments";

type SentImages = Pick<StreamMessage, "attachmentIds" | "attachments" | "inlineParts">;

/** What the bubble shows while the pictures upload. */
export function imagesBeforeUpload(images: readonly ImageAttachment[], bot: BotRecord): Partial<Message> {
  if (images.length === 0) return {};
  // A private bot's pictures are never stored, so nothing uploads.
  if (sendsInlineAttachments(bot)) return { attachments: inlineChips(images, isAgentBot(bot)) };
  return { imageDataUrls: images.map((img) => img.dataUrl), uploading: true };
}

/**
 * Ready the pictures for one message. `sent` is null when none got through;
 * `failed` go back to the box carrying their error.
 */
export async function uploadQuickImages(
  images: readonly ImageAttachment[], bot: BotRecord, userId: string,
): Promise<{ sent: SentImages | null; failed: ImageAttachment[] }> {
  const inline = async () => {
    const { parts, attachments } = await buildInlineParts(images, isAgentBot(bot));
    return { sent: { attachments, inlineParts: parts }, failed: [] };
  };
  if (sendsInlineAttachments(bot)) return inline();
  const { results, failed } = await uploadAttachmentsForSend(images, {
    source: "chat_upload", targetBot: bot.slug, entityId: userId,
  });
  // The bot turned private after this page loaded its roster.
  if (failed.some((img) => img.uploadError === PRIVATE_TARGET)) return inline();
  if (results.length === 0) return { sent: null, failed };
  return {
    sent: { attachmentIds: results.map((r) => r.assetId), attachments: results.map(uploadResultToAttachment) },
    failed,
  };
}

/** A sent message's pictures and files in Quick reply's transcript. */
export function QuickMessageAttachments({ message }: { message: Message }) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const attachments: MessageAttachment[] = message.attachments?.length
    ? message.attachments
    : (message.imageDataUrls ?? []).filter(Boolean).map((url, index) => ({
      assetId: `local:${index}`, kind: "image", mimeType: "image/*", urls: { original: url },
    }));
  if (attachments.length === 0) return null;
  const images = imageAttachments(attachments);
  return (
    <div className={`flex flex-wrap gap-2 ${message.content.trim() ? "mb-2" : ""}`}>
      {attachments.map((attachment, position) => {
        if (attachment.kind !== "image") {
          return <AttachmentChip key={`file-${position}`} attachment={attachment} uploading={message.uploading} />;
        }
        const index = images.indexOf(attachment);
        return (
          <AttachedImageButton key={`image-${index}`} attachment={attachment} index={index} count={images.length}
            uploading={message.uploading} onOpen={() => setOpenIndex(index)} />
        );
      })}
      {openIndex !== null && (
        <ImageLightbox attachments={images} index={openIndex} onClose={() => setOpenIndex(null)} />
      )}
    </div>
  );
}
