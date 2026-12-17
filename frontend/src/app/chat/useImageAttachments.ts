"use client";

import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import {
  chatUploadFile,
  chatUploadImage,
  uploadImages,
  type ChatUploadResult,
  type UploadResult,
} from "../../lib/uploads";
import { useChatImages } from "./useChatUiStore";
import { forgetSharedFiles } from "./sharedImages";
import type { MessageAttachment } from "./messageTypes";

// ----- Types ----------------------------------------------------------------

export interface ImageAttachment {
  /** Unique ID for React keys / removal */
  id: string;
  /** Original file (kept for size display) */
  file: File;
  /**
   * "image" previews as a thumbnail and goes inline to the model; "file"
   * (PDF, text, archive, …) shows as a file chip and uploads as-is (TASK-2795).
   */
  kind: "image" | "file";
  /** Object URL for thumbnail preview (revoked on removal); empty for files. */
  previewUrl: string;
  /**
   * data:image/…;base64,… ready to send to API.
   *
   * Cleared once `assetId` is set so the (potentially multi-MB) base64
   * string can be GC'd — at that point all renders should be sourcing the
   * thumb from `uploadResult.urls.thumb` instead.
   */
  dataUrl: string;
  /** Asset id returned by llm-bawt MediaStore after a successful upload. */
  assetId?: string;
  /** Full upload result — populated alongside assetId. */
  uploadResult?: ChatUploadResult;
  /** Error message if the most recent upload attempt failed. */
  uploadError?: string;
  /** Cache key of the OS share this came from; dropped from the cache on remove/send. */
  shareKey?: string;
}

// ----- Constants ------------------------------------------------------------

/**
 * Hard ceiling for attachments we can't safely shrink client-side (animated
 * GIFs — a canvas redraw would flatten them to a single frame). Resizable
 * raster types are never rejected for size; they're downscaled instead.
 */
const MAX_IMAGE_SIZE = 5 * 1024 * 1024; // 5 MB
/** Downscale resizable images whose encoded bytes exceed this. */
const RESIZE_TARGET_BYTES = 4 * 1024 * 1024; // 4 MB (headroom under the 5 MB vision-API cap)
/**
 * Longest-edge cap after downscale. Matches llm-bawt MediaStore's
 * MAX_LONG_EDGE (1568) so we don't upload bytes the server will only
 * re-encode away — the stored original is capped there regardless.
 */
const MAX_DIMENSION = 1568;
const ACCEPTED_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
/** Types we can re-encode via canvas without losing essential information. */
const RESIZABLE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const DEFAULT_MAX_IMAGES = 10;
/** Matches llm-bawt's default cap for file-kind uploads (100 MB). */
export const MAX_ATTACHED_FILE_SIZE = 100 * 1024 * 1024;

// ----- Helpers --------------------------------------------------------------

function isImageFile(file: File): boolean {
  return ACCEPTED_TYPES.has(file.type);
}

/**
 * Which kind an incoming file attaches as, or null to skip it. Images keep the
 * image path; with `allowFiles` anything else non-empty under the cap is a file.
 */
export function attachmentKindFor(
  file: Pick<File, "type" | "size">,
  allowFiles: boolean,
): "image" | "file" | null {
  if (isImageFile(file as File)) return "image";
  if (!allowFiles) return null;
  if (file.size <= 0 || file.size > MAX_ATTACHED_FILE_SIZE) return null;
  return "file";
}

/** The sent message's attachment for one upload; files keep name and size for the chip. */
export function uploadResultToAttachment(r: ChatUploadResult): MessageAttachment {
  return {
    assetId: r.assetId,
    kind: r.kind,
    mimeType: r.mimeType,
    width: r.width ?? undefined,
    height: r.height ?? undefined,
    // Images stay exactly as before; files carry what the chip shows.
    ...(r.kind === "file" ? { filename: r.filename, sizeBytes: r.sizeBytes } : {}),
    urls: r.urls,
  };
}

function revokePreview(img: ImageAttachment) {
  if (img.previewUrl) URL.revokeObjectURL(img.previewUrl);
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image decode failed"));
    img.src = url;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), type, quality));
}

/**
 * Downscale/re-encode an image File so it fits under RESIZE_TARGET_BYTES and
 * MAX_DIMENSION. Returns the ORIGINAL file untouched when it's already small
 * enough, when the type isn't safely resizable, or if decoding/encoding fails
 * (fail-open — a slightly-too-big attachment beats a dropped one).
 */
async function downscaleImageFile(file: File): Promise<File> {
  if (!RESIZABLE_TYPES.has(file.type)) return file;

  const url = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(url);
    const longEdge = Math.max(img.naturalWidth, img.naturalHeight);
    if (file.size <= RESIZE_TARGET_BYTES && longEdge <= MAX_DIMENSION) {
      return file; // already fine — keep exact original bytes/type
    }

    let scale = Math.min(1, MAX_DIMENSION / longEdge);
    for (let attempt = 0; attempt < 5; attempt++) {
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;
      ctx.drawImage(img, 0, 0, w, h);

      // Prefer WebP (smaller, preserves alpha); fall back to JPEG if the
      // browser can't encode WebP (toBlob returns null or a PNG).
      let outType = "image/webp";
      let blob = await canvasToBlob(canvas, outType, 0.85);
      if (!blob || blob.type !== outType) {
        outType = "image/jpeg";
        blob = await canvasToBlob(canvas, outType, 0.85);
      }
      if (!blob) return file;

      if (blob.size <= RESIZE_TARGET_BYTES || scale <= 0.25) {
        const ext = outType === "image/webp" ? "webp" : "jpg";
        const base = file.name.replace(/\.[^.]+$/, "");
        console.info(
          `[ImageAttach] downscaled ${file.name} ${img.naturalWidth}x${img.naturalHeight} ` +
            `(${(file.size / 1024 / 1024).toFixed(1)} MB) -> ${w}x${h} ` +
            `(${(blob.size / 1024 / 1024).toFixed(1)} MB, ${outType})`,
        );
        return new File([blob], `${base}.${ext}`, { type: outType });
      }
      scale *= 0.75; // still too big — shrink further and retry
    }
    return file;
  } catch (err) {
    console.warn(`[ImageAttach] downscale failed for ${file.name}, using original:`, err);
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

let _nextId = 0;
function nextId(): string {
  return `img-${Date.now()}-${_nextId++}`;
}

// ----- Hook -----------------------------------------------------------------

/**
 * Image attachments hook, scoped by an arbitrary namespace key.
 *
 * Why namespaced? Chat passes the bot slug so an image attached for codex
 * doesn't stay visible after switching to snark. Other consumers (agent task
 * forms, etc.) pass a stable string of their own (e.g. `__agents:review__`)
 * so they get their own isolated slice in the same store without colliding
 * with chat or each other.
 *
 * `isDragging` and the drag counter remain component-local — they're tied to
 * the live DOM event sequence, not per-namespace conversational state.
 */
export function useImageAttachments(
  bot: string,
  opts?: {
    /**
     * Cap on concurrently-attached images. Default 10 (chat).
     * When `maxImages === 1` the hook adopts REPLACE semantics — a new
     * attach clears the prior one (Studio's single-reference-image slot).
     * When `> 1` the existing chat behavior applies: new items are
     * appended and any overflow past the cap is dropped from the tail.
     */
    maxImages?: number;
    /**
     * Also accept non-image files (PDF, text, archives, …) as file chips.
     * Chat turns this on; image-only forms (tasks, studio) leave it off.
     */
    allowFiles?: boolean;
  },
) {
  const maxImages = opts?.maxImages ?? DEFAULT_MAX_IMAGES;
  const allowFiles = opts?.allowFiles ?? false;
  const { images, uploadingIds, setImages, setUploadingIds } = useChatImages(bot);
  const [isDragging, setIsDragging] = useState(false);
  const dragCounterRef = useRef(0);
  // Ref mirror of `images` so async upload callbacks resolve against the
  // latest entry list even after addFiles / removeImage have run.
  const imagesRef = useRef<ImageAttachment[]>(images);
  useEffect(() => {
    imagesRef.current = images;
  }, [images]);

  /** Process an array of Files, validate & convert, append to state */
  const addFiles = useCallback(async (files: File[], shareKeys?: string[]) => {
    const attached = new Set(imagesRef.current.map((i) => i.shareKey).filter(Boolean));
    const valid = files.flatMap((f, index) => {
      const shareKey = shareKeys?.[index];
      if (shareKey && attached.has(shareKey)) return [];
      const kind = attachmentKindFor(f, allowFiles);
      if (!kind) {
        console.warn(`[ImageAttach] Skipped unsupported file: ${f.name} (${f.type || "unknown type"}, ${f.size} B)`);
        return [];
      }
      return [{ file: f, kind, shareKey }];
    });
    if (valid.length === 0) return;

    const processed = await Promise.all(
      valid.map(async ({ file: original, kind, shareKey }): Promise<ImageAttachment | null> => {
        if (kind === "file") {
          // Files upload as-is (multipart); no preview or base64 copy.
          return { id: nextId(), file: original, kind, previewUrl: "", dataUrl: "", shareKey };
        }
        // Shrink oversized/huge raster images instead of dropping them.
        const file = await downscaleImageFile(original);
        // Only unshrinkable types (animated GIF) can still be over the cap.
        if (file.size > MAX_IMAGE_SIZE) {
          console.warn(
            `[ImageAttach] Skipped oversized (cannot resize ${file.type}): ` +
              `${file.name} (${(file.size / 1024 / 1024).toFixed(1)} MB)`,
          );
          return null;
        }
        return {
          id: nextId(),
          file,
          kind,
          previewUrl: URL.createObjectURL(file),
          dataUrl: await fileToBase64(file),
          shareKey,
        };
      }),
    );
    const results = processed.filter((r): r is ImageAttachment => r !== null);
    if (results.length === 0) return;

    setImages((prev) => {
      // Single-slot mode: a new attach REPLACES the current one. Revoke the
      // old preview and keep only the most recently added file (last-wins so
      // paste/drop/pick all feel like "overwrite").
      if (maxImages === 1) {
        prev.forEach(revokePreview);
        return results.slice(-1);
      }
      const combined = [...prev, ...results];
      if (combined.length > maxImages) {
        // Release surplus previews
        combined.slice(maxImages).forEach(revokePreview);
        const dropped = combined.slice(maxImages).flatMap((i) => (i.shareKey ? [i.shareKey] : []));
        if (dropped.length > 0) void forgetSharedFiles(dropped);
        return combined.slice(0, maxImages);
      }
      return combined;
    });
  }, [allowFiles, maxImages, setImages]);

  /** Remove a single attachment by id */
  const removeImage = useCallback((id: string) => {
    setImages((prev) => {
      const img = prev.find((i) => i.id === id);
      if (img) revokePreview(img);
      if (img?.shareKey) void forgetSharedFiles([img.shareKey]);
      return prev.filter((i) => i.id !== id);
    });
  }, [setImages]);

  /** Clear all attachments (call after sending) */
  const clearImages = useCallback(() => {
    setImages((prev) => {
      prev.forEach(revokePreview);
      const shareKeys = prev.flatMap((i) => (i.shareKey ? [i.shareKey] : []));
      if (shareKeys.length > 0) void forgetSharedFiles(shareKeys);
      return [];
    });
  }, [setImages]);

  // ----- Drag & Drop handlers (attach to the drop zone element) -----------

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    if (e.dataTransfer.types.includes("Files")) {
      setIsDragging(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDragging(false);
    }
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      dragCounterRef.current = 0;
      setIsDragging(false);

      const files = Array.from(e.dataTransfer.files);
      if (files.length > 0) {
        void addFiles(files);
      }
    },
    [addFiles],
  );

  // ----- Paste handler (attach to the textarea) ---------------------------

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      const items = Array.from(e.clipboardData.items);
      const pastedFiles = items
        .filter((item) => item.kind === "file" && (allowFiles || item.type.startsWith("image/")))
        .map((item) => item.getAsFile())
        .filter((f): f is File => f !== null);

      if (pastedFiles.length > 0) {
        e.preventDefault(); // don't paste binary garbage into textarea
        void addFiles(pastedFiles);
      }
    },
    [addFiles, allowFiles],
  );

  // ----- File picker (hidden input change handler) ------------------------

  const handleFileSelect = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? []);
      if (files.length > 0) {
        void addFiles(files);
      }
      // Reset so re-selecting the same file triggers onChange
      e.target.value = "";
    },
    [addFiles],
  );

  /** Upload all pending images to server storage, return results */
  const uploadAll = useCallback(
    async (opts?: { taskId?: string; projectId?: string }): Promise<UploadResult[]> => {
      const imageOnly = images.filter((img) => img.kind === "image");
      if (imageOnly.length === 0) return [];
      return uploadImages(
        imageOnly.map((img) => ({ dataUrl: img.dataUrl, filename: img.file.name })),
        opts,
      );
    },
    [images],
  );

  /**
   * Upload every currently-attached image to llm-bawt MediaStore (via the
   * /api/chat/uploads proxy) and stamp `assetId` + `uploadResult` on each.
   *
   * Idempotent: items that already have an `assetId` are skipped and their
   * existing result is returned.  Items that fail get `uploadError` set
   * and are returned in `errors` — the caller can decide whether to send
   * anyway or surface the error to the user.
   *
   * The base64 `dataUrl` is cleared on successfully-uploaded entries so
   * the multi-MB string can be garbage-collected; the composer thumbnail
   * continues to render from `previewUrl` (object URL) which is cheap.
   */
  const uploadPending = useCallback(
    async (opts?: {
      source?: "chat_upload" | "tool_generated" | "agent_attachment";
      entityId?: string;
      targetBot?: string;
    }): Promise<{
      results: ChatUploadResult[];
      errors: Array<{ id: string; error: string }>;
    }> => {
      const snapshot = imagesRef.current;
      if (snapshot.length === 0) return { results: [], errors: [] };

      // Mark every image as pending in one synchronous setState so the UI
      // shows spinners on every thumbnail at once rather than flickering
      // as uploads start.  Include images that already have a cached
      // assetId since they may need re-upload if the blob was GC'd.
      const pendingIds = snapshot.map((img) => img.id);
      if (pendingIds.length > 0) {
        setUploadingIds((prev) => {
          const next = { ...prev };
          for (const id of pendingIds) next[id] = true;
          return next;
        });
      }

      // Validate a cached assetId is still reachable before reusing it.
      // MediaStore blobs can be GC'd while the asset's DB row remains, and
      // the chat backend won't persist `attachments` when the blob lookup
      // throws FileNotFoundError — meaning the user's just-sent message
      // silently loses its image AND the optimistic bubble shows a broken
      // thumb (the cached `urls.thumb` 404s).  HEAD-probing the thumb URL
      // is cheap and catches the stale case.  If we have to re-upload, we
      // re-derive base64 from `img.file` since `dataUrl` was cleared on
      // the original successful upload (memory hygiene from TASK-228).
      const probeStale = async (url: string): Promise<boolean> => {
        try {
          const res = await fetch(url, { method: "HEAD", cache: "no-store" });
          return res.ok;
        } catch {
          return false;
        }
      };

      const settled = await Promise.allSettled(
        snapshot.map(async (img) => {
          if (img.assetId && img.uploadResult) {
            const stillAlive = await probeStale(
              img.uploadResult.urls.thumb ?? img.uploadResult.urls.original,
            );
            if (stillAlive) {
              return { id: img.id, result: img.uploadResult };
            }
            // Cache is stale (blob GC'd).  Fall through to re-upload from
            // the File handle — note we cleared dataUrl post-upload so we
            // have to re-derive it.
            console.warn(
              `[ImageAttach] cached assetId ${img.assetId} no longer reachable, re-uploading from file`,
            );
          }
          if (img.kind === "file") {
            return { id: img.id, result: await chatUploadFile(img.file, opts) };
          }
          const dataUrl = img.dataUrl && img.dataUrl.length > 0
            ? img.dataUrl
            : await fileToBase64(img.file);
          const result = await chatUploadImage(dataUrl, img.file.name, opts);
          return { id: img.id, result };
        }),
      );

      const results: ChatUploadResult[] = [];
      const errors: Array<{ id: string; error: string }> = [];
      const successById = new Map<string, ChatUploadResult>();

      for (let i = 0; i < settled.length; i++) {
        const outcome = settled[i];
        const img = snapshot[i];
        if (outcome.status === "fulfilled") {
          results.push(outcome.value.result);
          successById.set(outcome.value.id, outcome.value.result);
        } else {
          const message =
            outcome.reason instanceof Error
              ? outcome.reason.message
              : String(outcome.reason);
          errors.push({ id: img.id, error: message });
          console.warn(`[ImageAttach] upload failed for ${img.file.name}:`, outcome.reason);
        }
      }

      // Stamp assetId + uploadResult on each successful entry, clear errors
      // off retries, and drop the base64 dataUrl on success (memory hygiene).
      setImages((prev) =>
        prev.map((img) => {
          const ok = successById.get(img.id);
          if (ok) {
            return {
              ...img,
              assetId: ok.assetId,
              uploadResult: ok,
              uploadError: undefined,
              dataUrl: "",
            };
          }
          const failed = errors.find((e) => e.id === img.id);
          if (failed) {
            return { ...img, uploadError: failed.error };
          }
          return img;
        }),
      );

      // Always clear the spinner set, success or fail.
      if (pendingIds.length > 0) {
        setUploadingIds((prev) => {
          const next = { ...prev };
          for (const id of pendingIds) delete next[id];
          return next;
        });
      }

      return { results, errors };
    },
    [setImages, setUploadingIds],
  );

  // Memoized: the memoized Composer receives this object as a prop, so a
  // fresh literal per render would re-render it on every streamed token.
  return useMemo(() => ({
    images,
    isDragging,
    hasImages: images.length > 0,
    /** Map of attachment IDs currently uploading (for spinner overlays). */
    uploadingIds,
    addFiles,
    removeImage,
    clearImages,
    uploadAll,
    uploadPending,
    // Event handlers
    handleDragEnter,
    handleDragLeave,
    handleDragOver,
    handleDrop,
    handlePaste,
    handleFileSelect,
  }), [
    images, isDragging, uploadingIds, addFiles, removeImage, clearImages, uploadAll, uploadPending,
    handleDragEnter, handleDragLeave, handleDragOver, handleDrop, handlePaste, handleFileSelect,
  ]);
}
