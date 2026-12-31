import AttachmentChip from "./AttachmentChip";
import { AttachedImageButton } from "./AttachedImageButton";
import { imageAttachments, type Message, type MessageAttachment } from "./messageTypes";

/** The files and pictures of a user message. */
export function MessageAttachments({ message, onOpenLightbox }: {
  message: Message;
  onOpenLightbox?: (attachments: MessageAttachment[], index: number) => void;
}) {
  if (message.attachments && message.attachments.length > 0) {
    const attachments = imageAttachments(message.attachments);
    return (
      <div className="mb-2 flex flex-wrap gap-2">
        {message.attachments.map((attachment, attachmentIndex) => {
          // TASK-847: file attachments render as chips; the
          // lightbox only ever sees the image subset.
          if (attachment.kind !== "image") {
            return <AttachmentChip key={`file-${attachmentIndex}`} attachment={attachment} uploading={message.uploading} />;
          }
          const index = attachments.indexOf(attachment);
          // TASK-3693: keyed by position, matching the optimistic
          // branch below, so the upload swap reuses the same <img>.
          return (
            <AttachedImageButton
              key={`image-${index}`}
              attachment={attachment}
              index={index}
              count={attachments.length}
              uploading={message.uploading}
              onOpen={() => onOpenLightbox?.(attachments, index)}
            />
          );
        })}
      </div>
    );
  }
  if (!message.imageDataUrls?.some(Boolean)) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-2">
      {message.imageDataUrls.filter(Boolean).map((url, index, urls) => (
        <AttachedImageButton
          key={`image-${index}`}
          attachment={{ assetId: `local:${index}`, kind: "image", mimeType: "image/*", urls: { original: url } }}
          index={index}
          count={urls.length}
          uploading={message.uploading}
        />
      ))}
    </div>
  );
}
