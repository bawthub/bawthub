import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { Context } from "hono";

/**
 * TASK-3094: the operator's avatar files (models, animations, model photos and
 * display names) are install data, not part of any image. They live in
 * AVATAR_ASSETS_DIR (a mounted volume in baked installs). Without it, the
 * source tree's public/ folder is used, which is what Vite serves in dev mode.
 */
export function avatarAssetsDir(): string {
  return process.env.AVATAR_ASSETS_DIR?.trim() || path.join(process.cwd(), "public");
}

export const avatarModelsDir = () => path.join(avatarAssetsDir(), "models");
export const avatarPhotosDir = () => path.join(avatarAssetsDir(), "model-photos");
export const avatarNamesFile = () => path.join(avatarAssetsDir(), "model-names.json");

/** URL prefixes served from the assets folder rather than the built client. */
export const AVATAR_ASSET_URL_PREFIXES = ["/models/", "/model-photos/"] as const;
const NAMES_URL = "/model-names.json";

const CONTENT_TYPES: Record<string, string> = {
  ".vrm": "model/gltf-binary",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".fbx": "application/octet-stream",
  ".vrma": "model/gltf-binary",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".json": "application/json",
};

/** Map a request path to a file inside the assets folder; null if it escapes or isn't an asset path. */
export function resolveAvatarAssetPath(urlPath: string, root = avatarAssetsDir()): string | null {
  let decoded: string;
  try { decoded = decodeURIComponent(urlPath); } catch { return null; }
  if (decoded !== NAMES_URL && !AVATAR_ASSET_URL_PREFIXES.some((p) => decoded.startsWith(p))) return null;
  const base = path.resolve(root);
  const file = path.resolve(base, `.${decoded}`);
  const rel = path.relative(base, file);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return file;
}

/**
 * Serve an avatar asset, or a plain 404 when it is missing, so a missing model
 * never falls through to the SPA's index.html (which the loader then failed to
 * parse, leaving "Loading model…" forever).
 */
export function serveAvatarAsset(c: Context): Response | null {
  const file = resolveAvatarAssetPath(c.req.path);
  if (!file) return null;
  let stat: fs.Stats;
  const notFound = () => c.text(`Avatar file not found: ${c.req.path}`, 404);
  // A symlink inside the folder must not reach files outside it.
  let real: string;
  try {
    real = fs.realpathSync(file);
    const rel = path.relative(fs.realpathSync(avatarAssetsDir()), real);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return notFound();
    stat = fs.statSync(real);
  } catch { return notFound(); }
  if (!stat.isFile()) return notFound();
  const type = CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  // Avatar files are swapped in place under the same name, so browsers must
  // revalidate every load; the validators keep that a cheap 304.
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const lastModified = stat.mtime.toUTCString();
  const cacheHeaders = { "Cache-Control": "no-cache", ETag: etag, "Last-Modified": lastModified };
  const inm = c.req.header("If-None-Match");
  const ims = c.req.header("If-Modified-Since");
  const fresh = inm
    ? inm.split(",").some((t) => t.trim() === etag || t.trim() === "*")
    : !!ims && Date.parse(ims) >= Math.floor(stat.mtimeMs / 1000) * 1000;
  if (fresh) return new Response(null, { status: 304, headers: cacheHeaders });
  const body = Readable.toWeb(fs.createReadStream(real)) as ReadableStream<Uint8Array>;
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": type, "Content-Length": String(stat.size), ...cacheHeaders },
  });
}
