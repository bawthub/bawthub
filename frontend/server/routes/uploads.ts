/** Image uploads to blob storage, and serving them. */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { publicErrorText } from "../lib/publicError";
import { imageUploadLimit } from "../middleware/imageUploadLimit";

export const uploadRoutes = new Hono<AppEnv>();

uploadRoutes.post("/api/uploads", imageUploadLimit, async (c) => {
  try {
    const { ACCEPTED_TYPES, MAX_FILE_SIZE, persistImageBuffer } = await import("../lib/uploads-server");

    const contentType = c.req.header("content-type") || "";
    let buffer: Buffer;
    let filename: string;
    let mimeType: string;

    if (contentType.includes("multipart/form-data")) {
      const formData = await c.req.formData();
      const file = formData.get("file") as File | null;
      if (!file) return c.json({ error: "file is required" }, 400);
      if (!ACCEPTED_TYPES.has(file.type)) return c.json({ error: `Unsupported type: ${file.type}` }, 400);
      if (file.size > MAX_FILE_SIZE) return c.json({ error: "File too large (max 10MB)" }, 400);
      buffer = Buffer.from(await file.arrayBuffer());
      filename = file.name || "upload";
      mimeType = file.type;
    } else {
      const body = await c.req.json();
      const { dataUrl, filename: fname } = body;
      if (!dataUrl || typeof dataUrl !== "string") return c.json({ error: "dataUrl is required" }, 400);
      const match = dataUrl.match(/^data:(image\/\w+);base64,(.+)$/);
      if (!match) return c.json({ error: "Invalid data URL format" }, 400);
      mimeType = match[1];
      if (!ACCEPTED_TYPES.has(mimeType)) return c.json({ error: `Unsupported type: ${mimeType}` }, 400);
      buffer = Buffer.from(match[2], "base64");
      if (buffer.length > MAX_FILE_SIZE) return c.json({ error: "File too large (max 10MB)" }, 400);
      filename = fname || "upload";
    }

    const taskId = c.req.query("taskId") || undefined;
    const projectId = c.req.query("projectId") || undefined;

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- left out of the answer
    const { deduped: _deduped, ...response } = await persistImageBuffer(buffer, mimeType, filename, { taskId, projectId });
    return c.json(response);
  } catch (err) {
    // Check for backend unavailable
    try {
      const { isBackendUnavailable } = await import("../lib/uploads-server");
      if (isBackendUnavailable(err)) {
        return c.json({ error: "Upload storage backend unavailable; try again shortly" }, 503);
      }
    } catch { /* import failed */ }
    console.error("[uploads] Failed to process upload:", err);
    return c.json({ error: `Upload failed: ${publicErrorText(err, "uploads", "Unknown error")}` }, 500);
  }
});

uploadRoutes.get("/api/uploads/serve/*", async (c) => {
  const pathSegment = c.req.path.replace("/api/uploads/serve/", "");
  if (!pathSegment || pathSegment.includes("..")) {
    return new Response("Forbidden", { status: 403 });
  }
  try {
    const { getStorage } = await import("../lib/storage");
    const obj = await (await getStorage()).get(pathSegment);
    return new Response(new Uint8Array(obj.body), {
      headers: {
        "Content-Type": obj.contentType ?? "application/octet-stream",
        "Content-Length": String(obj.contentLength ?? obj.body.length),
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
      },
    });
  } catch (err) {
    try {
      const { BlobNotFoundError, BlobBackendUnavailableError } = await import("../lib/storage");
      if (err instanceof BlobNotFoundError) return new Response("Not found", { status: 404 });
      if (err instanceof BlobBackendUnavailableError) return c.json({ error: "Storage backend unavailable" }, 503);
    } catch { /* import failed */ }
    return new Response("Server error", { status: 500 });
  }
});
