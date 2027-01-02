/**
 * TASK-5113, TASK-4500: a file sent in a chat or picked on the avatar page
 * becomes an avatar on this install.
 *
 * It is refused if the viewer couldn't open it, and added beside the others. A
 * model already there is never replaced, and the same file sent twice is one avatar.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { mkdir, open, rm } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  AvatarFileError, AvatarTooLargeError, checkAvatarFile, checkPickedAvatar, MAX_AVATAR_BYTES, type AvatarBytes, type CheckedAvatar,
} from "@/lib/avatarFileCheck";
import { avatarModelsDir, listAvatarModels, modelPathToPhotoName, readAvatarNames, writeAvatarNames, type AvatarModelRow } from "./avatarAssets";
import { llmFetch } from "./llmFetch";

const FETCH_TIMEOUT_MS = 120_000;

export interface AddedAvatar { model: Pick<AvatarModelRow, "name" | "path">; added: boolean }

/** What to call it: its file name, or its maker's title when the file name is only numbers. */
function displayName(filename: string, title: string): string {
  const clean = (text: string) => text.replace(/[\p{C}<>"/\\]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
  const stem = clean(filename.replace(/\.(?:vrm|glb)$/i, ""));
  return /\p{L}/u.test(stem) ? stem : clean(title) || stem || "Avatar";
}

const numbered = (base: string, n: number, joiner: string) => n === 1 ? base : `${base}${joiner}${n}`;

function sameFile(a: string, b: string): boolean {
  try {
    return fs.statSync(a).size === fs.statSync(b).size && fs.readFileSync(a).equals(fs.readFileSync(b));
  } catch {
    return false;
  }
}

async function save(body: ReadableStream<Uint8Array>, to: string): Promise<void> {
  let size = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      size += chunk.length;
      if (size > MAX_AVATAR_BYTES) done(new AvatarTooLargeError());
      else done(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(body as never), limit, fs.createWriteStream(to, { flags: "wx" }));
}

type Check = (file: AvatarBytes, filename: string) => Promise<CheckedAvatar>;

async function checkSaved(file: string, filename: string, check: Check): Promise<CheckedAvatar> {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const slice = (start: number, end: number) => ({
      async arrayBuffer() {
        const bytes = new Uint8Array(Math.max(0, Math.min(end, size) - start));
        await handle.read(bytes, 0, bytes.length, start);
        return bytes.buffer;
      },
    });
    return await check({ size, slice }, filename);
  } finally {
    await handle.close();
  }
}

/** Adds the file as an avatar, or finds the one it already is. */
async function addAvatar(body: ReadableStream<Uint8Array>, filename: string, check: Check): Promise<AddedAvatar> {
  const dir = avatarModelsDir();
  await mkdir(dir, { recursive: true });
  // Not a model's ending, so a half-written file is never listed.
  const tmp = path.join(dir, `.adding-${randomUUID()}`);
  try {
    await save(body, tmp);
    const { title, kind } = await checkSaved(tmp, filename, check);

    const models = listAvatarModels();
    const same = models.find((m) => sameFile(tmp, path.join(dir, m.path.replace(/^\/models\//, ""))));
    if (same) return { model: { name: same.name, path: same.path }, added: false };

    const wanted = displayName(filename, title);
    const taken = new Set(models.map((m) => m.name.toLowerCase()));
    let name = wanted;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = numbered(wanted, n, " ");

    // Read first: an unreadable list of names must stop this before a model appears.
    const names = readAvatarNames();
    // A model's photo is filed without its ending, so two models can't differ by that alone.
    const photos = new Set(models.map((m) => modelPathToPhotoName(m.path)));
    const base = name.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[^A-Za-z0-9]+|_+$/g, "") || "avatar";
    for (let n = 1; ; n++) {
      const file = `${numbered(base, n, "-")}.${kind}`;
      if (photos.has(modelPathToPhotoName(`/models/${file}`))) continue;
      try {
        // link() fails rather than replace a file that is already there.
        fs.linkSync(tmp, path.join(dir, file));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
        throw err;
      }
      const model = { name, path: `/models/${file}` };
      writeAvatarNames({ ...names, [model.path]: name });
      return { model, added: true };
    }
  } finally {
    await rm(tmp, { force: true });
  }
}

/** Adds a VRM sent in chat. llm-bawt has checked that the asking user attached it. */
export async function addUploadedAvatar(
  upload: { asset: string; filename: string }, get: typeof llmFetch = llmFetch,
): Promise<AddedAvatar> {
  const response = await get(null, `/v1/uploads/${encodeURIComponent(upload.asset)}`, { timeoutMs: FETCH_TIMEOUT_MS });
  if (response.status === 404) throw new AvatarFileError("That file is no longer stored. Ask for it to be attached again.");
  if (!response.ok || !response.body) throw new Error(`upload fetch: HTTP ${response.status}`);
  return addAvatar(response.body, upload.filename, (file) => checkAvatarFile(file));
}

/** Adds a file picked on the avatar page: a VRM, or a plain 3D model in a `.glb`. */
export const addPickedAvatar = (body: ReadableStream<Uint8Array>, filename: string): Promise<AddedAvatar> =>
  addAvatar(body, filename, checkPickedAvatar);
