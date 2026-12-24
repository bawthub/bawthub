import type { Group } from "three";
import { LoaderUtils } from "three";
import type { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { freeModel } from "./modelMemory";
import { openForViewer } from "./openModels";
import { openModelFile, readFromFilePlugin } from "./modelFileReader";

/**
 * TASK-3890: keep large model files on the device between visits.
 *
 * Browsers don't keep very large files in their ordinary cache, so a big
 * avatar was downloaded in full on every visit even though the server offers a
 * cheap "unchanged" answer. Cache Storage has no such per-file limit. Every
 * load still asks the server first, because models are swapped under the same
 * name; only an unchanged file is read from the device.
 */
const MODEL_CACHE = "bawthub-models";
/** Smaller files are left to the browser's own cache. */
const MIN_BYTES = 8 * 1024 * 1024;
/** Oldest files go first once the kept models pass this. */
const MAX_BYTES = 600 * 1024 * 1024;

const sizeOf = (response: Response | undefined): number => Number(response?.headers.get("Content-Length")) || 0;

async function openCache(): Promise<Cache | null> {
  // Missing on plain-http installs; private windows can refuse to open it.
  if (typeof caches === "undefined") return null;
  try { return await caches.open(MODEL_CACHE); } catch { return null; }
}

/** Make room before storing, so the limit holds and a full disk is less likely. */
async function makeRoom(cache: Cache, url: string, incoming: number): Promise<void> {
  await cache.delete(url);
  const kept = await Promise.all((await cache.keys()).map(async (request) => (
    { request, bytes: sizeOf(await cache.match(request)) }
  )));
  let total = incoming + kept.reduce((sum, file) => sum + file.bytes, 0);
  for (const { request, bytes } of kept) {
    if (total <= MAX_BYTES) return;
    await cache.delete(request);
    total -= bytes;
  }
}

async function keep(cache: Cache, url: string, file: Blob, etag: string): Promise<void> {
  try {
    await makeRoom(cache, url, file.size);
    await cache.put(url, new Response(file, {
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "Content-Length": String(file.size),
        ETag: etag,
      },
    }));
  } catch (error) {
    // Out of space: this visit still has its model.
    console.warn("[avatar] could not keep the model on this device", error);
  }
}

/** A model file, from this device when the server says it is unchanged. A Blob,
 *  because the browser can hold one outside the page's own memory (TASK-3889). */
export async function fetchModelFile(url: string, signal?: AbortSignal): Promise<Blob> {
  const cache = await openCache();
  const kept = await cache?.match(url).catch(() => undefined);
  const etag = kept?.headers.get("ETag");
  const response = await fetch(url, etag ? { headers: { "If-None-Match": etag }, cache: "no-store", signal } : { signal });
  if (kept && response.status === 304) return kept.blob();
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const newTag = response.headers.get("ETag");
  const file = await response.blob();
  if (cache && newTag && file.size >= MIN_BYTES && file.size <= MAX_BYTES) {
    // Not awaited: the model shows without waiting for the disk.
    void keep(cache, url, file, newTag);
  }
  return file;
}

type ModelLoader = GLTFLoader | FBXLoader;
type Model = GLTF | Group;

const keepsFiles = new WeakSet<ModelLoader>();
/** Loaders whose next load is for the avatar viewer, and how to forget it. */
const viewerLoads = new WeakMap<ModelLoader, (url: string) => void>();

/** The next load on this loader belongs to the avatar viewer (see openModels). */
export function loadForViewer(loader: ModelLoader, forget: (url: string) => void): void {
  keepModelFiles(loader);
  viewerLoads.set(loader, forget);
}

/** Make a loader read its model through {@link fetchModelFile}. Safe to repeat. */
export function keepModelFiles(loader: ModelLoader): void {
  if (keepsFiles.has(loader)) return;
  keepsFiles.add(loader);
  if (loader instanceof GLTFLoader) loader.register(readFromFilePlugin);
  const parse = async (file: Blob, folder: string): Promise<Model> => (
    loader instanceof GLTFLoader
      ? loader.parseAsync(await openModelFile(file), folder)
      : loader.parse(await file.arrayBuffer(), folder)
  );
  loader.load = (url: string, onLoad: (model: never) => void, _onProgress?: unknown, onError?: (error: unknown) => void) => {
    const folder = LoaderUtils.extractUrlBase(url);
    const forget = viewerLoads.get(loader);
    viewerLoads.delete(loader);
    const model = forget
      ? openForViewer<Model>(url, {
        read: (signal) => fetchModelFile(url, signal),
        parse: (file) => parse(file, folder),
        free: (loaded) => ("parser" in loaded ? freeModel(loaded.scene, loaded.parser) : freeModel(loaded)),
        forget: () => forget(url),
      })
      : fetchModelFile(url).then((file) => parse(file, folder));
    model.then((loaded) => onLoad(loaded as never))
      .catch((error: unknown) => (onError ? onError(error) : console.error(error)));
  };
}
