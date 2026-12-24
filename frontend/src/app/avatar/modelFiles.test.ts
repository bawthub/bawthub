import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { Mesh } from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { fetchModelFile, keepModelFiles } from "./modelFiles";

const MB = 1024 * 1024;
const realFetch = globalThis.fetch;
const realCaches = Object.getOwnPropertyDescriptor(globalThis, "caches");

/** In-memory Cache Storage, insertion-ordered like the real one. */
class FakeCache {
  files = new Map<string, { body: ArrayBuffer; headers: Headers }>();
  full = false;
  async match(key: string) {
    const file = this.files.get(key);
    return file && new Response(file.body, { headers: file.headers });
  }
  /** Settles when the store under way has finished or failed. */
  stored: Promise<void> = Promise.resolve();
  private finish: (() => void) | null = null;
  async put(key: string, response: Response) {
    try {
      if (this.full) throw new DOMException("no space", "QuotaExceededError");
      this.files.set(key, { body: await response.arrayBuffer(), headers: response.headers });
    } finally {
      this.finish?.();
      this.finish = null;
    }
  }
  async keys() { return [...this.files.keys()]; }
  /** Storing starts by deleting the old copy, before the load returns. */
  async delete(key: string) {
    if (!this.finish) this.stored = new Promise((resolve) => { this.finish = resolve; });
    return this.files.delete(key);
  }
}

let cache: FakeCache;
/** What the server has now, and the status of each answer it gave. */
let server: { size: number; etag: string; status?: number };
let answers: number[];

beforeEach(() => {
  cache = new FakeCache();
  server = { size: 9 * MB, etag: 'W/"one"' };
  answers = [];
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { open: async () => cache } });
  globalThis.fetch = async (_url, init) => {
    const same = new Headers(init?.headers).get("If-None-Match") === server.etag;
    const status = server.status ?? (same ? 304 : 200);
    answers.push(status);
    return new Response(status === 200 ? new Uint8Array(server.size) : null, {
      status, headers: { ETag: server.etag, "Content-Length": String(server.size) },
    });
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  if (realCaches) Object.defineProperty(globalThis, "caches", realCaches);
  else Reflect.deleteProperty(globalThis, "caches");
});

/** Load a model and wait for its copy to be stored, however busy the host is. */
async function load(url: string): Promise<number> {
  const { size } = await fetchModelFile(url);
  await cache.stored;
  return size;
}

test("an unchanged large model is downloaded once", async () => {
  assert.equal(await load("/models/a.vrm"), 9 * MB);
  assert.equal(await load("/models/a.vrm"), 9 * MB);
  assert.deepEqual(answers, [200, 304]);
});

test("a model swapped under the same name is downloaded again and replaces the old one", async () => {
  await load("/models/a.vrm");
  server = { size: 10 * MB, etag: 'W/"two"' };
  assert.equal(await load("/models/a.vrm"), 10 * MB);
  assert.equal(await load("/models/a.vrm"), 10 * MB);
  assert.deepEqual(answers, [200, 200, 304]);
});

test("small models are left to the browser", async () => {
  server.size = MB;
  await load("/models/small.vrm");
  assert.equal(cache.files.size, 0);
});

test("the oldest models go when the limit is passed", async () => {
  server.size = 250 * MB;
  for (const name of ["a", "b", "c"]) await load(`/models/${name}.vrm`);
  assert.deepEqual([...cache.files.keys()], ["/models/b.vrm", "/models/c.vrm"]);
});

test("a full disk or no Cache Storage still loads the model", async () => {
  cache.full = true;
  assert.equal(await load("/models/a.vrm"), 9 * MB);
  Object.defineProperty(globalThis, "caches", { configurable: true, value: undefined });
  assert.equal(await load("/models/a.vrm"), 9 * MB);
});

test("a missing model reports the error and keeps nothing", async () => {
  server.status = 404;
  await assert.rejects(load("/models/gone.vrm"), /HTTP 404/);
  assert.equal(cache.files.size, 0);
  const loader = new GLTFLoader();
  keepModelFiles(loader);
  await assert.rejects(loader.loadAsync("/models/gone.vrm"), /HTTP 404/);
});

test("a glTF loader parses what it was given", async () => {
  const gltf = new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" }, scene: 0, scenes: [{ name: "kept" }] }));
  globalThis.fetch = async () => new Response(gltf);
  const loader = new GLTFLoader();
  keepModelFiles(loader);
  keepModelFiles(loader);
  assert.equal((await loader.loadAsync("/models/tiny.glb")).scene.name, "kept");
});

/** A binary glTF: one triangle whose data part starts with unused bytes. */
function triangle(extra: object = {}): Uint8Array<ArrayBuffer> {
  const pad = (bytes: Uint8Array, fill: number) => {
    const out = new Uint8Array(Math.ceil(bytes.length / 4) * 4).fill(fill);
    out.set(bytes);
    return out;
  };
  const points = new Float32Array([0, 0, 0, 9, 9, 9, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const bin = new Uint8Array(points.buffer);
  const json = pad(new TextEncoder().encode(JSON.stringify({
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
    bufferViews: [{ buffer: 0, byteOffset: 24, byteLength: 36 }], buffers: [{ byteLength: bin.length }], ...extra,
  })), 0x20);
  const out = new Uint8Array(28 + json.length + bin.length), view = new DataView(out.buffer);
  [0x46546c67, 2, out.length, json.length, 0x4e4f534a].forEach((n, i) => view.setUint32(i * 4, n, true));
  out.set(json, 20);
  view.setUint32(20 + json.length, bin.length, true);
  view.setUint32(24 + json.length, 0x004e4942, true);
  out.set(bin, 28 + json.length);
  return out;
}

async function openTriangle(extra?: object) {
  const whole: number[] = [];
  const real = Blob.prototype.arrayBuffer;
  const file = triangle(extra);
  globalThis.fetch = async () => new Response(file);
  Blob.prototype.arrayBuffer = function (this: Blob) { whole.push(this.size); return real.call(this); };
  try {
    const loader = new GLTFLoader();
    keepModelFiles(loader);
    const { scene } = await loader.loadAsync("/models/tri.vrm");
    const mesh = scene.children[0] as Mesh;
    return { points: Array.from(mesh.geometry.attributes.position.array), readWhole: whole.includes(file.length) };
  } finally {
    Blob.prototype.arrayBuffer = real;
  }
}

test("a binary model is read piece by piece, never as a whole", async () => {
  assert.deepEqual(await openTriangle(), { points: [1, 2, 3, 4, 5, 6, 7, 8, 9], readWhole: false });
});

test("a file with compressed geometry is still handed over whole", async () => {
  const { points, readWhole } = await openTriangle({ extensionsUsed: ["EXT_meshopt_compression"] });
  assert.deepEqual([points.length, readWhole], [9, true]);
});
