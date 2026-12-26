"use client";

import { useState, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { X, Download, Trash2, Check, Copy, Repeat2 } from "lucide-react";
import type {
  MediaGeneration,
  MediaProviderCapabilities,
} from "../_lib/mediaApi";
import { mediaApi } from "../_lib/mediaApi";
import { deleteLabel, providerLabel } from "./GenerationCard";

const MIME_EXTENSIONS: Record<string, string> = { jpeg: "jpg", quicktime: "mov", "svg+xml": "svg" };

/** File extension for a stored generation's MIME type, e.g. image/jpeg -> jpg. */
function extensionForMime(mime: string | null | undefined): string | null {
  const subtype = mime?.split(";")[0].split("/")[1]?.trim().toLowerCase();
  if (!subtype) return null;
  return MIME_EXTENSIONS[subtype] ?? subtype.replace(/[^a-z0-9]/g, "");
}

interface MediaLightboxProps {
  generation: MediaGeneration;
  onClose: () => void;
  onDelete: () => void;
  onUsePrompt?: (prompt: string) => void;
  alternateProvider?: MediaProviderCapabilities;
  rerunning?: boolean;
  onRerun?: (provider: MediaProviderCapabilities) => void;
}

export default function MediaLightbox({
  generation,
  onClose,
  onDelete,
  onUsePrompt,
  alternateProvider,
  rerunning,
  onRerun,
}: MediaLightboxProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Lock body scroll while open
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  // Close on Escape
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  const handleDownload = useCallback(() => {
    const url = mediaApi.contentUrl(generation.id);
    // Sanitize prompt for filename — take first 60 chars, replace non-alpha with dashes
    const slug = generation.prompt
      .slice(0, 60)
      .replace(/[^a-zA-Z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase();
    const ext = extensionForMime(generation.outputs[0]?.mime_type) ?? (generation.media_type === "video" ? "mp4" : "png");
    const filename = `${slug || "generation"}.${ext}`;

    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }, [generation]);

  const handleConfirmDelete = useCallback(() => {
    setConfirmDelete(false);
    onDelete();
  }, [onDelete]);

  const isVideo = generation.media_type === "video";

  return createPortal(
    <div
      className="fixed inset-0 z-popup flex flex-col items-center justify-center bg-black/90 backdrop-blur-sm"
      onClick={onClose}
    >
      {/* Close button — top right */}
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="absolute right-4 top-4 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-white/10 text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
      >
        <X className="h-4 w-4" />
      </button>

      {/* Media container */}
      <div
        className="flex items-center justify-center flex-1 w-full px-4"
        onClick={(e) => e.stopPropagation()}
      >
        {isVideo ? (
          <video
            src={mediaApi.contentUrl(generation.id)}
            poster={mediaApi.thumbnailUrl(generation.id)}
            controls
            playsInline
            autoPlay
            loop
            className="max-w-full max-h-[calc(100dvh-120px)] rounded-xl overflow-hidden shadow-2xl object-contain"
          />
        ) : (
          <img
            src={mediaApi.contentUrl(generation.id)}
            alt={generation.prompt}
            className="max-w-full max-h-[calc(100dvh-120px)] rounded-xl overflow-hidden shadow-2xl object-contain"
          />
        )}
      </div>

      {/* Info bar — bottom */}
      <div
        className="w-full max-w-3xl px-4 pb-4 pt-3 flex items-center justify-between gap-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Prompt + provider provenance */}
        <div className="min-w-0 flex-1">
          <p className="truncate text-body text-white/75">{generation.prompt}</p>
          <p className="mt-1 text-caption font-medium uppercase tracking-wide text-cyan-100/70">
            {providerLabel(generation.provider)} · {generation.model}
          </p>
        </div>

        {/* Action buttons */}
        <div className="flex items-center gap-2 shrink-0">
          {/* On a phone the delete question takes their place, so the caption keeps its room. */}
          <div className={`flex items-center gap-2 ${confirmDelete ? "max-sm:hidden" : ""}`}>
            {/* Copy prompt to composer */}
            {onUsePrompt && generation.prompt && (
              <button
                type="button"
                onClick={() => onUsePrompt(generation.prompt)}
                title="Copy prompt to composer"
                className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-white/10 text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
              >
                <Copy className="h-4 w-4" />
              </button>
            )}

            {alternateProvider && onRerun && (
              <button
                type="button"
                onClick={() => onRerun(alternateProvider)}
                disabled={rerunning}
                title={`Run with ${alternateProvider.label}`}
                aria-label={`Run with ${alternateProvider.label}`}
                className="flex h-11 items-center gap-2 rounded-full border border-cyan-200/30 bg-cyan-500/20 px-3 text-body font-medium text-cyan-50 transition hover:bg-cyan-400/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Repeat2 className={`h-4 w-4 ${rerunning ? "animate-pulse" : ""}`} />
                <span className="hidden sm:inline">Run with {alternateProvider.label}</span>
              </button>
            )}

            {/* Download */}
            <button
              type="button"
              onClick={handleDownload}
              title="Download"
              aria-label="Download generation"
              className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-white/10 text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
            >
              <Download className="h-4 w-4" />
            </button>
          </div>

          {/* Delete with inline confirm */}
          {confirmDelete ? (
            <div className="flex items-center gap-1.5">
              <span className="max-w-20 text-right text-caption leading-tight text-red-400">{deleteLabel(generation)}?</span>
              <button
                type="button"
                onClick={handleConfirmDelete}
                aria-label={deleteLabel(generation)}
                className="h-9 w-9 rounded-full border border-red-400/30 bg-red-500/20 hover:bg-red-500/30 flex items-center justify-center text-red-300 transition"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                aria-label="Cancel"
                className="h-9 w-9 rounded-full border border-white/10 bg-white/5 hover:bg-white/10 flex items-center justify-center text-white/50 transition"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              title={deleteLabel(generation)}
              aria-label={deleteLabel(generation)}
              className="flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-white/10 text-white transition hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
