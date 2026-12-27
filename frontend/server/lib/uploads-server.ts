// Server-side helpers for persisting image blobs into bawthub's upload
// store. Extracted from /api/uploads/route.ts so non-HTTP callers (e.g.
// the Docker sync routes when auto-fetching container icons) can reuse
// the same dedup + variant generation pipeline without proxying through
// HTTP.
//
// Storage layout (key namespace, identical for FS and S3 backends —
// see TASK-266 spec):
//   originals/<sha[0:2]>/<sha[2:4]>/<sha><ext>
//   derived/thumb_256/<sha[0:2]>/<sha[2:4]>/<sha>.jpg
//   derived/preview_1024/<sha[0:2]>/<sha[2:4]>/<sha>.jpg
//
// Served at: /api/uploads/serve/<variant>/<sha[0:2]>/<sha[2:4]>/<sha><ext>

import { prisma } from "./prisma";
import {
  BlobBackendUnavailableError,
  derivedKey,
  getStorage,
  originalKey,
  shaHex,
} from "./storage";
import { announceTaskChange } from "./taskWrites/announce";
import sharp from "sharp";

export const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
export const ACCEPTED_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

const VARIANTS = {
  thumb_256: { width: 256, height: 256, fit: "inside" as const },
  preview_1024: { width: 1024, height: 1024, fit: "inside" as const },
};

export interface PersistImageResult {
  id: string;
  sha256: string;
  url: string;
  thumbUrl: string;
  previewUrl: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  filename: string;
  deduped: boolean;
}

export interface PersistImageOptions {
  taskId?: string | null;
  projectId?: string | null;
}

export function extFromMime(mime: string): string {
  const map: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
  };
  return map[mime] || ".bin";
}

function serveUrl(variant: string, hash: string, ext: string): string {
  // The serve route encodes variant as a path segment, mirroring the FS
  // and S3 key layouts. `derived/thumb_256` → URL segments `derived`,
  // `thumb_256` so the route's `[...path]` catch-all reassembles the key.
  return `/api/uploads/serve/${variant}/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${hash}${ext}`;
}

interface ExistingUpload {
  id: string;
  sha256: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  filename: string;
}

/** URLs for an already-stored upload; the original's extension comes from
 *  the stored row, not the current request (same bytes may arrive with a
 *  different declared MIME type). */
function dedupedResult(existing: ExistingUpload): PersistImageResult {
  const derivedExt = ".jpg";
  return {
    id: existing.id,
    sha256: existing.sha256,
    url: serveUrl("originals", existing.sha256, extFromMime(existing.mimeType)),
    thumbUrl: serveUrl("derived/thumb_256", existing.sha256, derivedExt),
    previewUrl: serveUrl("derived/preview_1024", existing.sha256, derivedExt),
    width: existing.width,
    height: existing.height,
    sizeBytes: existing.sizeBytes,
    filename: existing.filename,
    deduped: true,
  };
}

/**
 * Persist an image buffer into the configured blob store with sha256
 * dedup, derived-variant generation, and an Upload row in the DB. Returns
 * the canonical URLs the frontend should reference.
 *
 * Throws if `mimeType` is unsupported, the buffer exceeds MAX_FILE_SIZE,
 * or the storage backend is unreachable. The dedup short-circuit is
 * DB-driven (sha256 lookup), so a repeated upload of the same bytes
 * never touches the backend — that detail matters when Garage is down
 * but we still want to serve a previously-stored image (the URL is
 * known, the GET path will succeed against the existing blob).
 */
export async function persistImageBuffer(
  buffer: Buffer,
  mimeType: string,
  filename: string,
  opts: PersistImageOptions = {},
): Promise<PersistImageResult> {
  if (!prisma) throw new Error("Database not configured");
  if (!ACCEPTED_TYPES.has(mimeType)) {
    throw new Error(`Unsupported type: ${mimeType}`);
  }
  if (buffer.length > MAX_FILE_SIZE) {
    throw new Error("File too large (max 10MB)");
  }

  const sha256 = shaHex(buffer);
  const ext = extFromMime(mimeType);
  const derivedExt = ".jpg";

  // Dedup — DB row owns the truth. If the row exists we return its URLs
  // without touching the backend, which lets dedup-hit uploads succeed
  // even when Garage is wedged.
  const existing = await prisma.upload.findUnique({ where: { sha256 } });
  if (existing) return dedupedResult(existing);

  // Dimensions — fast metadata-only read on the original buffer.
  const metadata = await sharp(buffer).metadata();
  const width = metadata.width ?? null;
  const height = metadata.height ?? null;

  // Derive variants in-memory (sharp → Buffer), then write all three blobs
  // through the storage backend. Backend writes are idempotent for
  // content-addressed keys — racing producers can't corrupt anything.
  const thumbBuf = await sharp(buffer)
    .resize(VARIANTS.thumb_256.width, VARIANTS.thumb_256.height, {
      fit: VARIANTS.thumb_256.fit,
      withoutEnlargement: true,
    })
    .jpeg({ quality: 80 })
    .toBuffer();

  const previewBuf = await sharp(buffer)
    .resize(VARIANTS.preview_1024.width, VARIANTS.preview_1024.height, {
      fit: VARIANTS.preview_1024.fit,
      withoutEnlargement: true,
    })
    .jpeg({ quality: 80 })
    .toBuffer();

  const storage = await getStorage();
  await storage.put(originalKey(sha256, ext), buffer, mimeType);
  await storage.put(derivedKey("thumb_256", sha256, derivedExt), thumbBuf, "image/jpeg");
  await storage.put(derivedKey("preview_1024", sha256, derivedExt), previewBuf, "image/jpeg");

  let upload;
  try {
    upload = await prisma.upload.create({
      data: {
        sha256,
        filename,
        mimeType,
        sizeBytes: buffer.length,
        width,
        height,
        taskId: opts.taskId ?? null,
        projectId: opts.projectId ?? null,
      },
    });
  } catch (err) {
    // A concurrent upload of the same bytes won the unique sha256 race.
    if ((err as { code?: unknown } | null)?.code !== "P2002") throw err;
    const winner = await prisma.upload.findUnique({ where: { sha256 } });
    if (!winner) throw err;
    return dedupedResult(winner);
  }
  // The task's row counts its uploads.
  if (upload.taskId) void announceTaskChange(new Set([upload.taskId]));

  return {
    id: upload.id,
    sha256,
    url: serveUrl("originals", sha256, ext),
    thumbUrl: serveUrl("derived/thumb_256", sha256, derivedExt),
    previewUrl: serveUrl("derived/preview_1024", sha256, derivedExt),
    width,
    height,
    sizeBytes: buffer.length,
    filename,
    deduped: false,
  };
}

/**
 * Surface — re-exported so the route handler can map storage failures
 * without importing from `./storage` separately.
 */
export { BlobBackendUnavailableError } from "./storage";

/** Branded for callers that want to special-case backend-down responses. */
export function isBackendUnavailable(err: unknown): boolean {
  return err instanceof BlobBackendUnavailableError;
}
