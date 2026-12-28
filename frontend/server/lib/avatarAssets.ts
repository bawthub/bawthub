import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { Context, MiddlewareHandler } from "hono";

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
const avatarNamesFile = () => path.join(avatarAssetsDir(), "model-names.json");

/** Avatar display names by model path. Only a missing file means "none yet"; an
 * unreadable one throws, so a rename can't replace every other name. */
export function readAvatarNames(): Record<string, string> {
  let text: string;
  try {
    text = fs.readFileSync(avatarNamesFile(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw err;
  }
  const names = JSON.parse(text);
  if (!names || typeof names !== "object" || Array.isArray(names)) throw new Error("model-names.json is not a list of names");
  return names;
}

/** Written beside the file and renamed over it, so a crash never leaves half a file. */
export function writeAvatarNames(names: Record<string, string>): void {
  const file = avatarNamesFile();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(names, null, 2));
  fs.renameSync(tmp, file);
}

export function modelPathToPhotoName(modelPath: string): string {
  const rel = modelPath.replace(/^\/models\//, "");
  const noExt = rel.replace(/\.[^/.]+$/, "");
  return noExt.replace(/\//g, "__");
}

export interface AvatarModelRow { name: string; path: string; hasPhoto: boolean }

/** The avatars on disk by display name, sorted; empty on an install with none yet. */
export function listAvatarModels(): AvatarModelRow[] {
  const MODELS_DIR = avatarModelsDir();
  const PHOTOS_DIR = avatarPhotosDir();
  const SKIP_DIRS = new Set(["animations"]);

  let names: Record<string, string> = {};
  try { names = readAvatarNames(); } catch (err) { console.error("Couldn't read the avatar names; listing file names:", err); }

  const hasPhoto = (mp: string) => fs.existsSync(path.join(PHOTOS_DIR, `${modelPathToPhotoName(mp)}.jpg`));

  const models: AvatarModelRow[] = [];
  // A fresh install has no models yet: that is an empty list, not an error.
  if (!fs.existsSync(MODELS_DIR)) return models;
  const topEntries = fs.readdirSync(MODELS_DIR, { withFileTypes: true });

  for (const entry of topEntries) {
    if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if ([".vrm", ".glb", ".gltf"].includes(ext)) {
        const mp = `/models/${entry.name}`;
        models.push({ name: names[mp] ?? path.basename(entry.name, ext), path: mp, hasPhoto: hasPhoto(mp) });
      }
    }
  }
  for (const entry of topEntries) {
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
    const subEntries = fs.readdirSync(path.join(MODELS_DIR, entry.name), { withFileTypes: true });
    for (const sub of subEntries) {
      if (!sub.isFile()) continue;
      const ext = path.extname(sub.name).toLowerCase();
      if ([".vrm", ".fbx", ".glb", ".gltf"].includes(ext)) {
        const mp = `/models/${entry.name}/${sub.name}`;
        models.push({ name: names[mp] ?? `${path.basename(sub.name, ext)} (${ext.slice(1).toUpperCase()})`, path: mp, hasPhoto: hasPhoto(mp) });
      }
    }
  }
  models.sort((a, b) => a.name.localeCompare(b.name));
  return models;
}

/**
 * TASK-3409: the BawtHub starter avatars (models, their motion files and
 * photos) ship in the image under starter-avatars/ so a fresh install has
 * models. They are copied into the assets folder on start when missing. A file
 * already there always wins, and the marker remembers what was seeded so a
 * starter the operator deleted is not brought back on the next boot.
 */
export const starterAvatarsDir = () =>
  path.join(process.cwd(), "starter-avatars");
export const STARTER_MARKER = ".starter-avatars.json";

function listFiles(root: string, rel = ""): string[] {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return []; }
  return entries.flatMap((e) => {
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) return listFiles(root, child);
    return e.isFile() ? [child] : [];
  });
}

function readMarker(target: string): Set<string> {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(target, STARTER_MARKER), "utf8"));
    if (Array.isArray(parsed?.seeded)) return new Set(parsed.seeded.filter((s: unknown) => typeof s === "string"));
  } catch { /* no marker yet */ }
  return new Set();
}

function writeMarker(target: string, seeded: Set<string>): void {
  fs.writeFileSync(path.join(target, STARTER_MARKER), `${JSON.stringify({ seeded: [...seeded].sort() }, null, 2)}\n`);
}

export function seedStarterAvatars(
  source = starterAvatarsDir(),
  target = avatarAssetsDir(),
): { copied: string[]; skipped: string[] } {
  const copied: string[] = [];
  const skipped: string[] = [];
  const files = listFiles(source).sort();
  if (!files.length) return { copied, skipped };
  const seeded = readMarker(target);
  const before = seeded.size;
  for (const rel of files) {
    const dest = path.join(target, rel);
    if (fs.existsSync(dest)) { seeded.add(rel); skipped.push(rel); continue; }
    if (seeded.has(rel)) { skipped.push(rel); continue; }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    // Copy to a temp file, then publish it with link(), which fails rather
    // than replace a file that appeared meanwhile (rename would overwrite it).
    // So an interrupted start never leaves a half file that would count as
    // "already there" forever, and an operator's file always wins. On a mount
    // without hard links, seeding stops before touching the final path: a
    // non-atomic copy there could leave a partial model that is then adopted.
    const tmp = `${dest}.seeding-${process.pid}`;
    fs.copyFileSync(path.join(source, rel), tmp);
    let published = false;
    try {
      fs.linkSync(tmp, dest);
      published = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") {
        throw new Error(
          `cannot publish starter avatar ${rel} atomically (link failed: ${code ?? err}); ` +
            "the avatar assets folder must support hard links",
          { cause: err },
        );
      }
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    seeded.add(rel);
    (published ? copied : skipped).push(rel);
  }
  if (seeded.size !== before || copied.length) writeMarker(target, seeded);
  return { copied, skipped };
}

/**
 * TASK-3817: the gestures a bot may pick for a reply. They name clips in the
 * shipped motion files, so they work on every VRM without extra animation files.
 */
export const STARTER_GESTURES = [
  { name: "Wave One Hand", description: "Use when greeting someone or saying goodbye" },
  { name: "Agree Gesture", description: "Use when agreeing, confirming, or saying yes" },
  { name: "Finger Wag No", description: "Use when disagreeing, correcting, or saying no" },
  { name: "Shrug", description: "Use when uncertain, hedging, or saying it depends" },
  { name: "Hand on Hip Gesture", description: "Use when confident, or emphasizing a point" },
] as const;
const GESTURES_SEEDED = "db:avatar-gestures";

interface GestureTable {
  count(): Promise<number>;
  createMany(args: {
    data: { name: string; description: string; sortOrder: number }[];
    skipDuplicates: boolean;
  }): Promise<{ count: number }>;
}

/**
 * Give an install with no gesture catalog the starter one, once: rows already
 * there are left alone, and gestures the operator deletes stay deleted. This
 * runs at start, not in a migration, so migrated databases stay empty for a
 * move from an older install.
 */
export async function seedStarterGestures(table: GestureTable, target = avatarAssetsDir()): Promise<number> {
  if (readMarker(target).has(GESTURES_SEEDED)) return 0;
  const added = (await table.count()) > 0 ? 0 : (await table.createMany({
    data: STARTER_GESTURES.map((g, i) => ({ ...g, sortOrder: i + 1 })),
    skipDuplicates: true,
  })).count;
  fs.mkdirSync(target, { recursive: true });
  writeMarker(target, readMarker(target).add(GESTURES_SEEDED));
  return added;
}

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
  const base = path.resolve(root);
  if (decoded === NAMES_URL) return path.join(base, NAMES_URL.slice(1));
  const prefix = AVATAR_ASSET_URL_PREFIXES.find((p) => decoded.startsWith(p));
  if (!prefix) return null;
  // TASK-3583: contain to the prefix's own folder after normalising, so
  // /models/../<sibling> can never reach other folders in the assets root.
  const subtree = path.join(base, prefix.slice(1, -1));
  const file = path.resolve(base, `.${decoded}`);
  return isInside(subtree, file) ? file : null;
}

function isInside(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

/** The folder a public asset path must stay in once symlinks are resolved. */
function publicBoundary(file: string, root: string): string {
  const top = path.relative(root, file).split(path.sep)[0];
  return top === NAMES_URL.slice(1) ? root : path.join(root, top);
}

/** Runs a check on requests for avatar files only, however the path is spelled. */
export function onAvatarFiles(check: MiddlewareHandler): MiddlewareHandler {
  return (c, next) => resolveAvatarAssetPath(c.req.path) ? check(c, next) : next();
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
    const root = path.resolve(avatarAssetsDir());
    // Inside the canonical assets root, inside its own public folder, and
    // never in the private folder, all on resolved paths.
    const realRoot = fs.realpathSync(root);
    if (!isInside(realRoot, real)) return notFound();
    const boundary = fs.realpathSync(publicBoundary(file, root));
    if (real !== boundary && !isInside(boundary, real)) return notFound();
    if (path.relative(realRoot, real).split(path.sep)[0] === "private-idles") return notFound();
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
