"use client";

import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import {
  chatUploadFile,
  chatUploadImage,
  uploadImages,
  type ChatUploadResult,
  type ChatUploadOptions,
  type UploadResult,
} from "../../lib/uploads";
import { TALL_MAX_BYTES, TALL_MAX_EDGE, isTallPicture } from "../../lib/tallPicture";
import { UNREADABLE_IMAGE_MESSAGE, readImageFile } from "../../lib/readImageFile";
import { notify } from "@/lib/notifications/notify";
import { useChatImages } from "./useChatUiStore";
import { forgetSaved, keepWhileSending } from "./savedAttachments";
import { forgetSharedFiles } from "./sharedImages";
import { rememberLocalPreview, measureLocalImage } from "./localAttachmentPreview";
import type { MessageAttachment } from "./messageTypes";

// ----- Types ----------------------------------------------------------------

export interface ImageAttachment {
  /** Unique ID for React keys / removal */
  id: string;
  /** What the composer shows and models read; a big picture is a shrunk copy. */
  file: File;
  /** The picture as it was picked, when `file` is a shrunk copy: uploaded beside it, for people (TASK-5127). */
  original?: File;
  /**
   * "image" previews as a thumbnail and goes inline to the model; "file"
   * (PDF, text, archive, …) shows as a file chip and uploads as-is (TASK-2795).
   */
  kind: "image" | "file";
  /** Object URL for thumbnail preview (revoked on removal); empty for files. */
  previewUrl: string;
  /** data:image/…;base64,… ready to send to API; empty for files. */
  dataUrl: string;
  /** Shown instead of the file's own size: 0 (hidden) or the stored size, for one already uploaded. */
  sizeBytes?: number;
  /** Error message if the most recent upload attempt failed. */
  uploadError?: string;
  /** Cache key of the OS share this came from; dropped from the cache on remove/send. */
  shareKey?: string;
}

/** Rules of the message these files join, when that isn't an ordinary draft. Keep it stable. */
export interface AttachmentHost {
  /** Why it takes no files now ("" to refuse silently), or null when it does. */
  refusal: () => string | null;
  /** Attachments it holds outside this box; they count toward the limit. */
  alreadyAttached: () => number;
  /** +1 when files start being read, -1 once they are in the box or dropped. */
  onReading: (change: 1 | -1) => void;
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
 * Longest-edge cap after downscale: the size models read, llm-bawt
 * MediaStore's MAX_LONG_EDGE. The picture itself is uploaded as it was picked,
 * up to the two limits below; past them the shrunk copy goes instead.
 */
const MAX_DIMENSION = 1568;
/** Largest picture uploaded as it is. Matches llm-bawt's image cap (routes/uploads.py). */
export const MAX_ORIGINAL_BYTES = 40 * 1024 * 1024;
/** Most pixels the server decodes (media/asset_kinds.py). It reads a JPEG at reduced size, so that can have more. */
const maxOriginalPixels = (type: string) => (type === "image/jpeg" ? 170_000_000 : 50_000_000);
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

/** What to tell the user about files that couldn't be attached; null when all could. */
export function skippedFilesMessage(skipped: Pick<File, "name" | "size">[], overLimit: number, maxImages: number): string | null {
  const lines: string[] = [];
  if (skipped.length > 0) {
    const names = skipped.length > 3
      ? `${skipped.slice(0, 3).map((f) => f.name).join(", ")} and ${skipped.length - 3} more`
      : skipped.map((f) => f.name).join(", ");
    const why = skipped.every((f) => f.size <= 0) ? "empty"
      : skipped.every((f) => f.size > MAX_IMAGE_SIZE) ? "too large" : "the wrong type, empty or too large";
    lines.push(`Not attached: ${names} (${why}).`);
  }
  if (overLimit > 0) {
    lines.push(`A message holds ${maxImages} attachments, so ${overLimit} ${overLimit === 1 ? "was" : "were"} left out.`);
  }
  return lines.length > 0 ? lines.join(" ") : null;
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

/**
 * What the bubble shows until the upload answers, when a send has a file in it:
 * every attachment at its final size, so the bubble doesn't grow later. An
 * images-only send shows its `imageDataUrls` instead.
 */
export function attachmentsBeforeUpload(images: readonly ImageAttachment[]): MessageAttachment[] | undefined {
  if (!images.some((img) => img.kind === "file")) return undefined;
  return images.map((img) => ({
    assetId: `local:${img.id}`, kind: img.kind, mimeType: img.file.type, urls: { original: img.dataUrl },
    ...(img.kind === "file" ? { filename: img.file.name, sizeBytes: img.file.size } : {}),
  }));
}

function revokePreview(img: ImageAttachment) {
  if (img.previewUrl) URL.revokeObjectURL(img.previewUrl);
}

/** TASK-3867: ids a spoken message is going out with, by bot. */
const claimedByCall = new Map<string, ReadonlySet<string>>();

export function claimForCall(botId: string, ids: readonly string[]): void {
  if (ids.length > 0) claimedByCall.set(botId, new Set(ids));
  else claimedByCall.delete(botId);
}

/** What a typed send may take from the box, and what a spoken one already has. */
export function splitClaimed(images: ImageAttachment[]): { free: ImageAttachment[]; claimed: ImageAttachment[] } {
  const isClaimed = (img: ImageAttachment) => [...claimedByCall.values()].some((ids) => ids.has(img.id));
  return { free: images.filter((i) => !isClaimed(i)), claimed: images.filter(isClaimed) };
}

/** Drop attachments for good: free their previews, saved copies and cached shares. */
export function releaseAttachments(sent: readonly ImageAttachment[]): void {
  sent.forEach(revokePreview);
  forgetSaved(sent);
  const shareKeys = sent.flatMap((i) => (i.shareKey ? [i.shareKey] : []));
  if (shareKeys.length > 0) void forgetSharedFiles(shareKeys);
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

/** Whether the server takes this picture as it is. */
export function canUploadOriginal(file: Pick<File, "size" | "type">, width: number, height: number): boolean {
  return file.size <= MAX_ORIGINAL_BYTES && width * height <= maxOriginalPixels(file.type);
}

/** The picked file held by the page: a phone can take the one on disk away before the message is sent. */
async function heldCopy(file: File): Promise<File | undefined> {
  try {
    return new File([await file.arrayBuffer()], file.name, { type: file.type });
  } catch (err) {
    console.warn(`[ImageAttach] couldn't keep the full-size ${file.name}:`, err);
    return undefined;
  }
}

/**
 * Downscale/re-encode an image File so it fits under RESIZE_TARGET_BYTES and
 * MAX_DIMENSION, or the larger limits of a tall picture (a whole page), whose
 * text a smaller copy would lose. A shrunk one comes with its `original` when
 * that can be uploaded. Returns the given file untouched when it's already small
 * enough, when the type isn't safely resizable, or if decoding/encoding fails
 * (fail-open — a slightly-too-big attachment beats a dropped one).
 */
async function downscaleImageFile(file: File): Promise<Pick<ImageAttachment, "file" | "original">> {
  if (!RESIZABLE_TYPES.has(file.type)) return { file };

  const url = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(url);
    const longEdge = Math.max(img.naturalWidth, img.naturalHeight);
    const tall = isTallPicture(img.naturalWidth, img.naturalHeight, file.type);
    const maxEdge = tall ? TALL_MAX_EDGE : MAX_DIMENSION;
    const maxBytes = tall ? TALL_MAX_BYTES : RESIZE_TARGET_BYTES;
    if (file.size <= maxBytes && longEdge <= maxEdge) {
      return { file }; // already fine — keep exact original bytes/type
    }

    let scale = Math.min(1, maxEdge / longEdge);
    for (let attempt = 0; attempt < 5; attempt++) {
      const w = Math.max(1, Math.round(img.naturalWidth * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return { file };
      ctx.drawImage(img, 0, 0, w, h);

      // Prefer WebP (smaller, preserves alpha); fall back to JPEG if the
      // browser can't encode WebP (toBlob returns null or a PNG).
      let outType = "image/webp";
      let blob = await canvasToBlob(canvas, outType, 0.85);
      if (!blob || blob.type !== outType) {
        outType = "image/jpeg";
        blob = await canvasToBlob(canvas, outType, 0.85);
      }
      if (!blob) return { file };

      if (blob.size <= maxBytes || scale <= 0.25) {
        const ext = outType === "image/webp" ? "webp" : "jpg";
        const base = file.name.replace(/\.[^.]+$/, "");
        console.info(
          `[ImageAttach] downscaled ${file.name} ${img.naturalWidth}x${img.naturalHeight} ` +
            `(${(file.size / 1024 / 1024).toFixed(1)} MB) -> ${w}x${h} ` +
            `(${(blob.size / 1024 / 1024).toFixed(1)} MB, ${outType})`,
        );
        const original = canUploadOriginal(file, img.naturalWidth, img.naturalHeight) ? await heldCopy(file) : undefined;
        return { file: new File([blob], `${base}.${ext}`, { type: outType }), ...(original ? { original } : {}) };
      }
      scale *= 0.75; // still too big — shrink further and retry
    }
    return { file };
  } catch (err) {
    console.warn(`[ImageAttach] downscale failed for ${file.name}, using original:`, err);
    return { file };
  } finally {
    URL.revokeObjectURL(url);
  }
}

let _nextId = 0;
function nextId(): string {
  return `img-${Date.now()}-${_nextId++}`;
}

/** Upload one attachment: a file, or a picture at the size it was picked. */
export async function uploadAttachment(img: ImageAttachment, opts?: ChatUploadOptions): Promise<ChatUploadResult> {
  if (img.kind === "file") return chatUploadFile(img.file, opts);
  const result = img.original
    ? await chatUploadFile(img.original, { ...opts, modelCopy: img.dataUrl })
    : await chatUploadImage(img.dataUrl, img.file.name, opts);
  // TASK-3693: the sent bubble keeps this local copy until the server thumb decodes.
  rememberLocalPreview(result.assetId, img.dataUrl);
  return result;
}

/** TASK-3867: a call uploads the box early; a typed send then reuses that upload. */
const uploadsByFile = new WeakMap<File, Map<string, Promise<ChatUploadResult>>>();

function uploadOnce(img: ImageAttachment, opts?: ChatUploadOptions): Promise<ChatUploadResult> {
  const target = JSON.stringify([opts?.source, opts?.entityId, opts?.targetBot, opts?.sessionId ?? null]);
  const uploads = uploadsByFile.get(img.file) ?? new Map<string, Promise<ChatUploadResult>>();
  uploadsByFile.set(img.file, uploads);
  const earlier = uploads.get(target);
  if (earlier) return earlier;
  const upload = uploadAttachment(img, opts);
  uploads.set(target, upload);
  upload.catch(() => uploads.delete(target));
  return upload;
}

/**
 * Upload a send's attachments to llm-bawt MediaStore (via the
 * /api/chat/uploads proxy). `failed` holds the ones that didn't make it, each
 * stamped with its `uploadError`, ready to go back to the composer.
 */
export async function uploadAttachmentsForSend(
  images: readonly ImageAttachment[],
  opts?: ChatUploadOptions,
): Promise<{ results: ChatUploadResult[]; failed: ImageAttachment[] }> {
  const settled = await Promise.allSettled(images.map((img) => uploadOnce(img, opts)));
  const results: ChatUploadResult[] = [];
  const failed: ImageAttachment[] = [];
  settled.forEach((outcome, i) => {
    if (outcome.status === "fulfilled") return void results.push(outcome.value);
    const { reason } = outcome;
    console.warn(`[ImageAttach] upload failed for ${images[i].file.name}:`, reason);
    failed.push({ ...images[i], uploadError: reason instanceof Error ? reason.message : String(reason) });
  });
  return { results, failed };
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
    host?: AttachmentHost;
  },
) {
  const maxImages = opts?.maxImages ?? DEFAULT_MAX_IMAGES;
  const allowFiles = opts?.allowFiles ?? false;
  const host = opts?.host;
  const { images, setImages } = useChatImages(bot);
  const [isDragging, setIsDragging] = useState(false);
  const dragCounterRef = useRef(0);
  // Ref mirror of `images` so async upload callbacks resolve against the
  // latest entry list even after addFiles / removeImage have run.
  const imagesRef = useRef<ImageAttachment[]>(images);
  useEffect(() => {
    imagesRef.current = images;
  }, [images]);

  /** Process an array of Files, validate & convert, append to state */
  const readInto = useCallback(async (files: File[], shareKeys?: string[]) => {
    const attached = new Set(imagesRef.current.map((i) => i.shareKey).filter(Boolean));
    const skipped: File[] = [];
    let overLimit = 0;
    const reportSkipped = () => {
      const message = skippedFilesMessage(skipped, overLimit, maxImages);
      if (message) notify.warning(message, { dedupeKey: "attachments-skipped" });
    };
    const valid = files.flatMap((f, index) => {
      const shareKey = shareKeys?.[index];
      if (shareKey && attached.has(shareKey)) return [];
      const kind = attachmentKindFor(f, allowFiles);
      if (!kind) {
        skipped.push(f);
        return [];
      }
      return [{ file: f, kind, shareKey }];
    });
    if (valid.length === 0) return reportSkipped();

    let unreadable = false;
    const processed = await Promise.all(
      valid.map(async ({ file: picked, kind, shareKey }): Promise<ImageAttachment | null> => {
        if (kind === "file") {
          // Files upload as-is (multipart); no preview or base64 copy.
          return { id: nextId(), file: picked, kind, previewUrl: "", dataUrl: "", shareKey };
        }
        // Shrink oversized/huge raster images instead of dropping them.
        const { file, original } = await downscaleImageFile(picked);
        // Only unshrinkable types (animated GIF) can still be over the cap.
        if (file.size > MAX_IMAGE_SIZE) {
          skipped.push(file);
          return null;
        }
        const dataUrl = await readImageFile(file).catch(() => null);
        if (dataUrl === null) {
          unreadable = true;
          return null;
        }
        return {
          id: nextId(),
          file,
          ...(original ? { original } : {}),
          kind,
          previewUrl: URL.createObjectURL(file),
          dataUrl: measureLocalImage(dataUrl),
          shareKey,
        };
      }),
    );
    if (unreadable) notify.error(UNREADABLE_IMAGE_MESSAGE, { dedupeKey: "unreadable-image" });
    const results = processed.filter((r): r is ImageAttachment => r !== null);
    if (results.length === 0) return reportSkipped();
    // Its message was sent or closed while these were read.
    if (host && host.refusal() !== null) return results.forEach(revokePreview);

    setImages((prev) => {
      // Single-slot mode: a new attach REPLACES the current one. Revoke the
      // old preview and keep only the most recently added file (last-wins so
      // paste/drop/pick all feel like "overwrite").
      if (maxImages === 1) {
        prev.forEach(revokePreview);
        return results.slice(-1);
      }
      // A reload may have put the same shared file back while this one was read.
      const inBox = new Set(prev.flatMap((i) => (i.shareKey ? [i.shareKey] : [])));
      const isRepeat = (i: ImageAttachment) => !!i.shareKey && inBox.has(i.shareKey);
      results.filter(isRepeat).forEach(revokePreview);
      const combined = [...prev, ...results.filter((i) => !isRepeat(i))];
      const room = Math.max(prev.length, maxImages - (host?.alreadyAttached() ?? 0));
      if (combined.length > room) {
        overLimit = combined.length - room;
        // Release surplus previews
        combined.slice(room).forEach(revokePreview);
        const dropped = combined.slice(room).flatMap((i) => (i.shareKey ? [i.shareKey] : []));
        if (dropped.length > 0) void forgetSharedFiles(dropped);
        return combined.slice(0, room);
      }
      return combined;
    });
    reportSkipped();
  }, [allowFiles, host, maxImages, setImages]);

  const addFiles = useCallback(async (files: File[], shareKeys?: string[]) => {
    if (!host) return readInto(files, shareKeys);
    const refusal = host.refusal();
    if (refusal !== null) {
      if (refusal) notify.warning(refusal, { dedupeKey: "attachments-refused" });
      return;
    }
    host.onReading(1);
    try { await readInto(files, shareKeys); } finally { host.onReading(-1); }
  }, [host, readInto]);

  /** Remove a single attachment by id */
  const removeImage = useCallback((id: string) => {
    setImages((prev) => {
      const img = prev.find((i) => i.id === id);
      if (img) revokePreview(img);
      if (img?.shareKey) void forgetSharedFiles([img.shareKey]);
      return prev.filter((i) => i.id !== id);
    });
  }, [setImages]);

  /** Drop attachments for good: free their previews and cached shares. */
  const releaseImages = useCallback((sent: readonly ImageAttachment[]) => releaseAttachments(sent), []);

  /**
   * TASK-3749: empty the composer and hand its attachments to a send. The send
   * leaves the composer in the same paint as its bubble appears, so nothing on
   * screen moves later, when the upload finishes. The taker must end with
   * `releaseImages` (sent) or `putBack` (not sent). Any that a spoken message
   * is already going out with stay (TASK-3867).
   */
  const takeImages = useCallback((): ImageAttachment[] => {
    let taken: ImageAttachment[] = [];
    setImages((prev) => {
      const { free, claimed } = splitClaimed(prev);
      taken = free;
      keepWhileSending(free);
      return claimed;
    });
    return taken;
  }, [setImages]);

  /** Return taken attachments, ahead of anything attached since. `released`
   * ones lost their preview when they seemed sent, so they get a new one. */
  const putBack = useCallback((unsent: readonly ImageAttachment[], released = false) => {
    if (unsent.length === 0) return;
    const returned = !released ? unsent
      : unsent.map((img) => (img.kind === "image" ? { ...img, previewUrl: URL.createObjectURL(img.file) } : img));
    // One whose upload failed may be back already.
    setImages((prev) => [...returned.filter((img) => !prev.some((there) => there.id === img.id)), ...prev]);
  }, [setImages]);

  /** Clear all attachments (call after sending) */
  const clearImages = useCallback(() => releaseImages(takeImages()), [releaseImages, takeImages]);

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

  // Memoized: the memoized Composer receives this object as a prop, so a
  // fresh literal per render would re-render it on every streamed token.
  return useMemo(() => ({
    images,
    isDragging,
    hasImages: images.length > 0,
    addFiles,
    removeImage,
    clearImages,
    takeImages,
    putBack,
    releaseImages,
    uploadAll,
    // Event handlers
    handleDragEnter,
    handleDragLeave,
    handleDragOver,
    handleDrop,
    handlePaste,
    handleFileSelect,
  }), [
    images, isDragging, addFiles, removeImage, clearImages, takeImages, putBack, releaseImages, uploadAll,
    handleDragEnter, handleDragLeave, handleDragOver, handleDrop, handlePaste, handleFileSelect,
  ]);
}
