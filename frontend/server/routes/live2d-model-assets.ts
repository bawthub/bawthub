import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { Hono, type Context } from "hono";
import { requestUser, userRequired } from "../lib/identity/requestUser";
import { verifiedServiceCaller } from "../lib/identity/serviceCaller";

// The shared guard can intentionally admit anonymous requests when sessions are off.
// Operator-supplied models are private even on those installations.
export function requireLive2DModelIdentity(c: Context): Response | undefined {
  if (!requestUser(c) && !verifiedServiceCaller(c)) return userRequired(c);
}

export const LIVE2D_MODELS_DIR = "/opt/bawthub-addons/live2d/models";
export const LIVE2D_MODELS_URL = "/models/live2d";

// Only model data belongs on the application origin, not HTML, SVG or scripts.
const contentTypes: Record<string, string> = {
  ".json": "application/json",
  ".moc3": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
};

// Mount on the public app only, after the same identity chain as the Core.
export function live2dModelAssetRoutes(directory = LIVE2D_MODELS_DIR) {
  return new Hono().get(`${LIVE2D_MODELS_URL}/*`, async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Cross-Origin-Resource-Policy", "same-origin");
    c.header("X-Content-Type-Options", "nosniff");

    const denied = requireLive2DModelIdentity(c);
    if (denied) return denied;

    const pathname = new URL(c.req.url).pathname;
    if (!pathname.startsWith(`${LIVE2D_MODELS_URL}/`)) return c.notFound();
    let segments: string[];
    try {
      segments = pathname.slice(LIVE2D_MODELS_URL.length + 1).split("/").map(decodeURIComponent);
    } catch {
      return c.notFound();
    }
    // Asset requests stay inside a model folder. The root catalog seed is not an asset.
    if (segments.length < 2 || segments.some((s) => !s || s.startsWith(".") || /[/\\\x00-\x1f\x7f]/.test(s))) {
      return c.notFound();
    }
    const mime = contentTypes[path.extname(segments.at(-1)!).toLowerCase()];
    if (!mime) return c.notFound();

    let file: Awaited<ReturnType<typeof open>> | undefined;
    try {
      const root = await realpath(directory);
      const target = await realpath(path.join(root, ...segments));
      if (!target.startsWith(root + path.sep)) return c.notFound();
      file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = await file.stat();
      if (!stat.isFile()) return c.notFound();
      const headers = { "Content-Type": mime, "Content-Length": String(stat.size) };
      // Hono dispatches HEAD via GET and discards the response body.
      if (c.req.method === "HEAD") return c.body(null, 200, headers);
      const stream = Readable.toWeb(file.createReadStream());
      file = undefined; // The stream owns the handle now.
      return c.body(stream as ReadableStream<Uint8Array>, 200, headers);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return c.notFound();
      return c.text("Live2D models are unavailable", 503);
    } finally {
      await file?.close();
    }
  });
}
