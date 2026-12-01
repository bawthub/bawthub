"use client";

/**
 * Full-surface drag-and-drop overlay shown while image files hover over the
 * chat.  JSX moved verbatim from ChatUI.tsx (TASK-193 phase 7); lives at the
 * chat root with the other image-attachment pieces (useImageAttachments,
 * ImagePreviewStrip, ImageLightbox).
 */
import { ImagePlus } from "lucide-react";

export default function ImageDropOverlay({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm border-2 border-dashed border-blue-400/60 rounded-xl pointer-events-none">
      <div className="flex flex-col items-center gap-2 text-blue-300">
        <ImagePlus className="w-10 h-10" />
        <span className="text-title font-medium">Drop images here</span>
        <span className="text-body text-white/50">JPEG, PNG, GIF, WebP — max 5 MB each</span>
      </div>
    </div>
  );
}
