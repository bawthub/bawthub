"use client";

import React, { useRef, useState } from "react";
import { X, ImagePlus, AlertCircle, Loader2 } from "lucide-react";
import type { ImageAttachment } from "./useImageAttachments";
import ImageLightbox from "./ImageLightbox";
import { attachmentIconFor } from "./AttachmentChip";

interface ImagePreviewStripProps {
  images: ImageAttachment[];
  onRemove: (id: string) => void;
  onAddFiles: (files: File[]) => void;
  /** Map of attachment IDs currently uploading — overlays a spinner. */
  uploadingIds?: Record<string, true>;
  /** Chat composer: the "add more" picker takes any file, not just images. */
  acceptFiles?: boolean;
}

const IMAGE_ACCEPT = "image/jpeg,image/png,image/gif,image/webp";

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function ImagePreviewStrip({ images, onRemove, onAddFiles, uploadingIds, acceptFiles = false }: ImagePreviewStripProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  if (images.length === 0) return null;

  return (
    <>
      <div className="flex items-center gap-2 px-2 py-1.5 overflow-x-auto scrollbar-thin scrollbar-thumb-white/10">
        {images.map((img) => {
          const isUploading = Boolean(uploadingIds?.[img.id]);
          const hasError = Boolean(img.uploadError);
          const isFile = img.kind === "file";
          const FileTypeIcon = isFile ? attachmentIconFor(img.file.type, img.file.name) : null;
          return (
            <div
              key={img.id}
              data-attachment-kind={img.kind}
              className={`relative group flex-shrink-0 h-16 rounded-lg overflow-hidden border bg-white/5 ${
                isFile ? "w-44" : "w-16"
              } ${hasError ? "border-red-500/70" : "border-white/15"}`}
              title={hasError ? `Upload failed: ${img.uploadError}` : isFile ? img.file.name : undefined}
            >
              {FileTypeIcon ? (
                <div className="flex h-full w-full items-center gap-2 px-2.5 text-left">
                  <FileTypeIcon className="h-6 w-6 flex-shrink-0 text-sky-300" aria-hidden />
                  <div className="min-w-0">
                    <div className="truncate text-caption text-white/90">{img.file.name}</div>
                    <div className="text-caption text-white/50">{formatSize(img.file.size)}</div>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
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
              {/* Uploading overlay — semi-opaque scrim + spinner */}
              {isUploading && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/55">
                  <Loader2 className="w-5 h-5 text-white/90 animate-spin" />
                </div>
              )}
              {/* Error overlay — corner badge that stays visible (no hover gating) */}
              {hasError && !isUploading && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-red-500/30">
                  <AlertCircle className="w-5 h-5 text-red-200 drop-shadow" />
                </div>
              )}
              {/* Remove button */}
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); onRemove(img.id); }}
                className="absolute -top-0.5 -right-0.5 w-5 h-5 rounded-full bg-black/70 border border-white/20 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity hover:bg-red-500/80"
                title={`Remove ${img.file.name}`}
              >
                <X className="w-3 h-3 text-white" />
              </button>
              {/* Size badge (file tiles already show their size) */}
              {!isFile && (
                <div className="absolute bottom-0 inset-x-0 bg-black/60 text-caption text-white/70 text-center py-0.5 leading-none opacity-0 group-hover:opacity-100 transition-opacity">
                  {formatSize(img.file.size)}
                </div>
              )}
            </div>
          );
        })}
        {/* Add more button */}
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
      </div>

      {lightboxUrl && (
        <ImageLightbox url={lightboxUrl} onClose={() => setLightboxUrl(null)} />
      )}
    </>
  );
}

export default React.memo(ImagePreviewStrip);
