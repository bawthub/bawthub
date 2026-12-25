import { RequestError } from "./requestError";
import { proxifyUploadUrl } from "./uploadUrls";

export interface UploadResult {
  id: string;
  sha256: string;
  url: string;
  thumbUrl: string;
  previewUrl: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  filename: string;
}

export async function uploadImage(
  dataUrl: string,
  filename?: string,
  opts?: { taskId?: string; projectId?: string },
): Promise<UploadResult> {
  const params = new URLSearchParams();
  if (opts?.taskId) params.set("taskId", opts.taskId);
  if (opts?.projectId) params.set("projectId", opts.projectId);
  const qs = params.toString();

  const res = await fetch(`/api/uploads${qs ? `?${qs}` : ""}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dataUrl, filename }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new RequestError(body.error || `Upload failed (${res.status})`, res.status);
  }

  return res.json();
}

export async function uploadImages(
  images: Array<{ dataUrl: string; filename?: string }>,
  opts?: { taskId?: string; projectId?: string },
): Promise<UploadResult[]> {
  return Promise.all(
    images.map((img) => uploadImage(img.dataUrl, img.filename, opts)),
  );
}

// ---------------------------------------------------------------------------
// Chat-scoped uploads (llm-bawt MediaStore via /api/chat/uploads)
// ---------------------------------------------------------------------------
//
// The /api/uploads endpoints above hit bawthub's own Upload model — used by
// the agent task system.  Chat attachments live in a different store (the
// llm-bawt MediaStore exposed at /v1/uploads) so they can be referenced by
// chat_history rows by asset_id, persist across sessions, and serve WebP
// thumbnails directly.  The bawthub frontend talks to that store via the
// /api/chat/uploads/* proxy (TASK-227).
//
// The llm-bawt response shape is asset-id / urls-object / snake_case; we
// normalize it to a friendlier camelCase result here and rewrite the
// upstream `/v1/uploads/...` URLs so the browser fetches them through the
// proxy (same-origin, auth headers attached automatically).

export type ChatUploadSource =
  | "chat_upload"
  | "tool_generated"
  | "agent_attachment";

export interface ChatUploadResult {
  assetId: string;
  /** "image" assets have thumb/preview; "file" assets (PDF, text, …) have download. */
  kind: "image" | "file";
  sha256: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  filename?: string;
  /** Frontend-facing URLs (already rewritten to the bawthub proxy). */
  urls: { original: string; thumb?: string; preview?: string; download?: string };
}

interface ChatUploadResponse {
  asset_id: string;
  kind?: string;
  sha256: string;
  mime_type: string;
  width?: number | null;
  height?: number | null;
  size_bytes: number;
  filename?: string | null;
  urls: { original: string; thumb?: string; preview?: string; download?: string };
}

function chatUploadHeaders(entityId: string | undefined): Record<string, string> {
  // Identity: the server binds the upload to the request's user. The
  // X-Entity-Hint header can only confirm that user (boundUser rejects a
  // mismatch); it is not a fallback identity.
  const headers: Record<string, string> = {};
  if (entityId && entityId.length > 0 && entityId !== "_anonymous") {
    headers["X-Entity-Hint"] = entityId;
  }
  return headers;
}

/** The upload's destination bot is private: send the file inline instead. */
export const PRIVATE_TARGET = "private_target";
export class PrivateTargetError extends Error {
  constructor() { super(PRIVATE_TARGET); this.name = "PrivateTargetError"; }
}

function chatUploadUrl(source: ChatUploadSource | undefined, targetBot?: string, library?: boolean): string {
  const params = new URLSearchParams();
  if (source) params.set("source", source);
  // TASK-3360: the server re-checks the destination's current privacy and
  // refuses storage for a private bot, whatever this tab's roster says.
  if (targetBot) params.set("target_bot", targetBot);
  if (library) params.set("library", "true");
  const qs = params.toString();
  return `/api/chat/uploads${qs ? `?${qs}` : ""}`;
}

async function readChatUploadResponse(res: Response, filename: string | undefined): Promise<ChatUploadResult> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    if (res.status === 409 && body.detail === PRIVATE_TARGET) throw new PrivateTargetError();
    throw new Error(
      body.detail || body.error || `Chat upload failed (${res.status})`,
    );
  }
  const data = (await res.json()) as ChatUploadResponse;
  const optional = (url: string | undefined) => (typeof url === "string" ? proxifyUploadUrl(url) : undefined);
  return {
    assetId: data.asset_id,
    kind: data.kind === "file" ? "file" : "image",
    sha256: data.sha256,
    mimeType: data.mime_type,
    width: data.width ?? null,
    height: data.height ?? null,
    sizeBytes: data.size_bytes,
    filename: data.filename ?? filename,
    urls: {
      original: proxifyUploadUrl(data.urls.original),
      ...(data.urls.thumb ? { thumb: optional(data.urls.thumb) } : {}),
      ...(data.urls.preview ? { preview: optional(data.urls.preview) } : {}),
      ...(data.urls.download ? { download: optional(data.urls.download) } : {}),
    },
  };
}

/**
 * Upload a general file (PDF, text, archive, …) to the chat media store as
 * multipart, so a large file is streamed instead of held as base64 (TASK-2795).
 * `library` adds it to the media library instead: a picture keeps its full
 * resolution, and it stays until its owner deletes it.
 */
export async function chatUploadFile(
  file: File,
  opts?: { source?: ChatUploadSource; entityId?: string; targetBot?: string; library?: boolean },
): Promise<ChatUploadResult> {
  const form = new FormData();
  form.append("file", file, file.name);
  const res = await fetch(chatUploadUrl(opts?.source, opts?.targetBot, opts?.library), {
    method: "POST",
    headers: chatUploadHeaders(opts?.entityId),
    body: form,
  });
  return readChatUploadResponse(res, file.name);
}


export async function chatUploadImage(
  dataUrl: string,
  filename?: string,
  opts?: { source?: ChatUploadSource; entityId?: string; targetBot?: string },
): Promise<ChatUploadResult> {
  // llm-bawt accepts multipart OR `{"data_url": "...", "filename": "..."}`.
  // Images use JSON: the dataURL is already base64 in memory, so an extra
  // Blob roundtrip would just double the bytes.
  const res = await fetch(chatUploadUrl(opts?.source, opts?.targetBot), {
    method: "POST",
    headers: { ...chatUploadHeaders(opts?.entityId), "Content-Type": "application/json" },
    body: JSON.stringify({ data_url: dataUrl, filename }),
  });
  const result = await readChatUploadResponse(res, filename);
  // Image uploads keep the caller's name, as before.
  return { ...result, filename };
}
