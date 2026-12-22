"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useMediaCaption } from "@/lib/mediaCaptions";
import { localImageSize, useStableImageSrc } from "./localAttachmentPreview";
import type { MessageAttachment } from "./messageTypes";

/** TASK-3611: an attached image's thumbnail; its background caption is the alt
 *  text and hover tooltip once ready. */
export function AttachedImageButton({ attachment, index, count, uploading, onOpen }: {
  attachment: MessageAttachment;
  index: number;
  count: number;
  uploading?: boolean;
  onOpen?: () => void;
}) {
  const caption = useMediaCaption(attachment.assetId, attachment.caption);
  // TASK-3693: keep the local preview until the server copy is decoded.
  const src = useStableImageSrc(attachment.assetId, attachment.urls.thumb ?? attachment.urls.original);
  // Reserve the box from frame one: size measured when the image was attached.
  // Locked on first known value so the upload swap can't resize the box.
  const known = attachment.width && attachment.height
    ? { width: attachment.width, height: attachment.height }
    : localImageSize(src);
  const [firstSize] = useState(known);
  const size = firstSize ?? known;
  return (
    <button
      type="button"
      onClick={onOpen}
      title={caption}
      className="relative block overflow-hidden rounded-lg border border-white/10 transition-colors hover:border-white/25 focus:outline-none focus:ring-2 focus:ring-blue-400/50"
      aria-label={`Open attached image ${index + 1} of ${count}${caption ? `: ${caption}` : ""}`}
    >
      <img
        src={src}
        alt={caption ?? `Attached image ${index + 1}`}
        width={size?.width}
        height={size?.height}
        className="block max-h-[200px] max-w-[200px] object-cover"
        loading="lazy"
        decoding="sync"
        draggable={false}
      />
      {/* Only a slow upload shows it: a quick one would flash. */}
      {uploading && (
        <span className="pointer-events-none absolute inset-0 flex animate-fade-in items-center justify-center bg-black/55" style={{ animationDelay: "1s", animationFillMode: "both" }}>
          <Loader2 className="h-5 w-5 animate-spin text-white/90" aria-label="Uploading image" />
        </span>
      )}
    </button>
  );
}
