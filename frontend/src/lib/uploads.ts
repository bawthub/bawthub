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
  sha256: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  filename?: string;
  /** Frontend-facing URLs (already rewritten to the bawthub proxy). */
  urls: { original: string; thumb: string; preview: string };
}


export async function chatUploadImage(
  dataUrl: string,
  filename?: string,
  opts?: { source?: ChatUploadSource; entityId?: string },
): Promise<ChatUploadResult> {
  const params = new URLSearchParams();
  if (opts?.source) params.set("source", opts.source);
  const qs = params.toString();

  // llm-bawt accepts multipart OR `{"data_url": "...", "filename": "..."}`.
  // JSON keeps the client tiny — no FormData ceremony, the dataURL is already
  // base64 in memory so an extra Blob roundtrip would just double the bytes.
  //
  // Identity: the server binds the upload to the request's user. The
  // X-Entity-Hint header can only confirm that user (boundUser rejects a
  // mismatch); it is not a fallback identity.
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts?.entityId && opts.entityId.length > 0 && opts.entityId !== "_anonymous") {
    headers["X-Entity-Hint"] = opts.entityId;
  }

  const res = await fetch(`/api/chat/uploads${qs ? `?${qs}` : ""}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ data_url: dataUrl, filename }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      body.detail || body.error || `Chat upload failed (${res.status})`,
    );
  }

  const data = (await res.json()) as {
    asset_id: string;
    sha256: string;
    mime_type: string;
    width?: number | null;
    height?: number | null;
    size_bytes: number;
    urls: { original: string; thumb: string; preview: string };
  };

  return {
    assetId: data.asset_id,
    sha256: data.sha256,
    mimeType: data.mime_type,
    width: data.width ?? null,
    height: data.height ?? null,
    sizeBytes: data.size_bytes,
    filename,
    urls: {
      original: proxifyUploadUrl(data.urls.original),
      thumb: proxifyUploadUrl(data.urls.thumb),
      preview: proxifyUploadUrl(data.urls.preview),
    },
  };
}
