"use client";

import React, { useRef, useState } from "react";
import { X, ImagePlus, AlertCircle } from "lucide-react";
import type { ImageAttachment } from "./useImageAttachments";
import ImageLightbox from "./ImageLightbox";
import { attachmentIconFor } from "./AttachmentChip";
import { formatBytes } from "@/lib/format";

interface ImagePreviewStripProps {
  images: ImageAttachment[];
  onRemove: (id: string) => void;
  /** Leave out to hide the "add more" tile (Quick reply only pastes). */
  onAddFiles?: (files: File[]) => void;
  /** Chat composer: the "add more" picker takes any file, not just images. */
  acceptFiles?: boolean;
}

const IMAGE_ACCEPT = "image/jpeg,image/png,image/gif,image/webp";

function ImagePreviewStrip({ images, onRemove, onAddFiles, acceptFiles = false }: ImagePreviewStripProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  if (images.length === 0) return null;

  return (
    <>
      <div data-attachment-strip="" className="flex items-center gap-2 px-2 py-1.5 overflow-x-auto scrollbar-thin scrollbar-thumb-white/10">
        {images.map((img) => {
          const hasError = Boolean(img.uploadError);
          const isFile = img.kind === "file";
          const size = img.sizeBytes ?? img.file.size; // 0: unknown
          const FileTypeIcon = isFile ? attachmentIconFor(img.file.type, img.file.name) : null;
          return (
            <div
              key={img.id}
              data-attachment-kind={img.kind}
              className={`relative group flex-shrink-0 h-16 ${
                !isFile ? "w-16" : hasError ? "min-w-44 max-w-72" : "w-44"
              }`}
              title={hasError ? `${img.file.name}: upload failed: ${img.uploadError}` : isFile ? img.file.name : undefined}
            >
              {/* Only this wrapper clips, so the remove target can reach into the gutter. */}
              <div className={`relative h-full rounded-lg overflow-hidden border bg-white/5 ${hasError ? "border-red-500/70" : "border-white/15"}`}>
              {FileTypeIcon ? (
                <div className={`flex h-full w-full items-center gap-2 px-2.5 text-left ${hasError ? "bg-red-500/30" : ""}`}>
                  {hasError
                    ? <AlertCircle className="h-6 w-6 flex-shrink-0 text-red-200" role="img" aria-label="Upload failed" />
                    : <FileTypeIcon className="h-6 w-6 flex-shrink-0 text-sky-300" aria-hidden />}
                  <div className="min-w-0">
                    {/* A failed file shows its whole name, so similar files can be told apart before a retry. */}
                    <div className={`text-caption text-white/90 ${hasError ? "line-clamp-2 leading-tight [overflow-wrap:anywhere]" : "truncate"}`}>{img.file.name}</div>
                    {size > 0 && <div className="text-caption text-white/50">{formatBytes(size)}</div>}
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  // A phone's keyboard closing would move the photo from under the tap.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setLightboxUrl(img.previewUrl)}
                  className="w-full h-full"
                >
                  <img
                    src={img.previewUrl}
                    alt={img.file.name}
                    className="w-full h-full object-cover"
                    draggable={false}
                  />
                </button>
              )}
              {/* Image error overlay, always visible; a failed file shows the alert in place of its icon */}
              {hasError && !isFile && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-red-500/30">
                  <AlertCircle className="w-5 h-5 text-red-200 drop-shadow" />
                </div>
              )}
              {/* Size badge (file tiles already show their size) */}
              {!isFile && size > 0 && (
                <div className="pointer-events-none absolute bottom-0 inset-x-0 bg-black/60 text-caption text-white/70 text-center py-0.5 leading-none opacity-0 group-hover:opacity-100 transition-opacity">
                  {formatBytes(size)}
                </div>
              )}
              </div>
              {/* Remove button: a 36px target around the small ×. */}
              <button
                type="button"
                // Keeps the message box focused, and a phone's keyboard open.
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => { e.stopPropagation(); onRemove(img.id); }}
                className="group/remove absolute -top-1.5 -right-1.5 w-9 h-9 flex items-center justify-center hover-reveal opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
                title={`Remove ${img.file.name}`}
                aria-label={`Remove ${img.file.name}`}
              >
                <span className="flex h-5 w-5 items-center justify-center rounded-full border border-white/20 bg-black/70 group-hover/remove:bg-red-500/80">
                  <X className="w-3 h-3 text-white" />
                </span>
              </button>
            </div>
          );
        })}
        {/* Add more button */}
        {onAddFiles && <>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex-shrink-0 w-16 h-16 rounded-lg border border-dashed border-white/15 bg-white/[0.03] hover:bg-white/[0.06] flex items-center justify-center text-white/30 hover:text-white/50 transition-colors"
            title={acceptFiles ? "Add more files" : "Add more images"}
          >
            <ImagePlus className="w-5 h-5" />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={acceptFiles ? undefined : IMAGE_ACCEPT}
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              if (files.length > 0) onAddFiles(files);
              e.target.value = "";
            }}
          />
        </>}
      </div>

      {lightboxUrl && (
        <ImageLightbox url={lightboxUrl} onClose={() => setLightboxUrl(null)} />
      )}
    </>
  );
}

export default React.memo(ImagePreviewStrip);
