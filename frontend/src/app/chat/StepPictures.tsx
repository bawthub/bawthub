"use client";
import { type CSSProperties, useState } from "react";
import AttachmentChip from "./AttachmentChip";
import ImageLightbox from "./ImageLightbox";
import { imageAttachments, type MessageAttachment } from "./messageTypes";
import { normalizeToolName } from "./toolPresentation";

/** Steps whose picture is what they returned: a thumbnail while closed, the big picture once open (TASK-4878). */
export function enlargesWhenOpen(toolName: string): boolean {
  const name = normalizeToolName(toolName);
  return name === "Read" || name === "browser_take_screenshot";
}

/** A picture's box, sized before it loads so the chat below never moves. */
function pictureWidth({ width, height }: MessageAttachment): CSSProperties {
  return width && height
    ? { aspectRatio: `${width} / ${height}`, width: `min(100%, ${width}px, ${(50 * width / height).toFixed(2)}vh)` }
    : { maxHeight: "50vh" };
}

/** An open step's pictures, big. */
export function OpenStepPictures({ attachments, className = "" }: { attachments?: MessageAttachment[]; className?: string }) {
  const [open, setOpen] = useState<number | null>(null);
  const pictures = imageAttachments(attachments);
  if (pictures.length === 0) return null;
  return (
    <div className={`min-w-0 space-y-1 ${className}`} data-step-pictures="open">
      {pictures.map((picture, index) => (
        <button key={picture.assetId} type="button" aria-label="Enlarge picture"
          onClick={(event) => { event.stopPropagation(); setOpen(index); }}
          style={{ width: pictureWidth(picture).width }}
          className="group/picture flex min-h-11 min-w-11 max-w-full cursor-zoom-in items-center rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60">
          {/* The button keeps a 44px tap area; only the box inside it takes a tiny picture's size. */}
          <span style={pictureWidth(picture)}
            className="block max-w-full overflow-hidden rounded-lg border border-white/10 transition-colors group-hover/picture:border-white/25">
            <img src={picture.urls.preview ?? picture.urls.original} alt="The picture from this step" loading="lazy" draggable={false}
              className="block h-full max-h-[inherit] w-full object-contain" />
          </span>
        </button>
      ))}
      {open !== null && <ImageLightbox attachments={pictures} index={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** What a step returned, under it at every density (TASK-483): thumbnails, and files as chips (TASK-847). */
export function StepAttachmentStrip({ attachments, className = "" }: { attachments?: MessageAttachment[]; className?: string }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!attachments?.length) return null;
  // The viewer pages through the pictures only.
  const images = imageAttachments(attachments);
  return (
    <div className={`flex flex-wrap gap-2 px-2.5 pb-2 ${className}`} data-step-pictures="strip">
      {attachments.map((att) => {
        if (att.kind !== "image") return <AttachmentChip key={att.assetId} attachment={att} stopPropagation />;
        const i = images.indexOf(att);
        return (
          <button
            type="button"
            key={att.assetId}
            onClick={(e) => { e.stopPropagation(); setOpen(i); }}
            // The tap area takes the strip's own spare room: below, and beside the last one. Nothing moves or is covered.
            className="relative block cursor-zoom-in rounded-lg border border-white/10 transition-colors after:absolute after:-bottom-2 after:left-0 after:top-0 after:w-full last:after:min-w-11 hover:border-white/25 focus:outline-none focus:ring-2 focus:ring-blue-400/50"
            aria-label={`Open picture ${i + 1} of ${images.length}`}
          >
            <img
              src={att.urls.thumb ?? att.urls.original}
              alt={`Picture ${i + 1}`}
              width={att.width ?? undefined}
              height={att.height ?? undefined}
              className="block max-h-[200px] max-w-[200px] rounded-[inherit] object-cover"
              loading="lazy"
              draggable={false}
            />
          </button>
        );
      })}
      {open !== null && <ImageLightbox attachments={images} index={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
