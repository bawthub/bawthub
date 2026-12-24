import type { GLTFLoaderPlugin, GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";

/**
 * TASK-3889: read a binary glTF piece by piece from its file.
 *
 * Given the whole file in memory, three.js copies its data part once more, then
 * copies every piece out of that, and keeps the data part for as long as the
 * model is open. A 180 MB avatar held over 500 MB while loading, enough for a
 * phone to kill the page. Here only the pieces being used are in memory.
 */
const GLB_MAGIC = 0x46546c67; // "glTF"
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

interface BufferViewDef { buffer: number; byteOffset?: number; byteLength?: number }
interface GltfJson {
  buffers?: { uri?: string }[];
  bufferViews?: BufferViewDef[];
  extensionsUsed?: string[];
}

/** The data part of each opened file, by the glTF description read from it. */
const dataParts = new WeakMap<object, Blob>();

/** What to hand `GLTFLoader.parse`: the description alone when its data can be
 *  read from the file as needed, otherwise the whole file. */
export async function openModelFile(file: Blob): Promise<ArrayBuffer> {
  const head = new DataView(await file.slice(0, 20).arrayBuffer());
  const readable = head.byteLength === 20
    && head.getUint32(0, true) === GLB_MAGIC && head.getUint32(4, true) === 2 && head.getUint32(16, true) === JSON_CHUNK;
  if (!readable) return file.arrayBuffer();

  const jsonEnd = 20 + head.getUint32(12, true);
  const json = JSON.parse(await file.slice(20, jsonEnd).text()) as GltfJson;
  const dataHead = new DataView(await file.slice(jsonEnd, jsonEnd + 8).arrayBuffer());
  // three.js's own decoder for compressed geometry wants the whole data part.
  const wantsWholeFile = json.extensionsUsed?.some((name) => name.endsWith("_meshopt_compression"));
  if (wantsWholeFile || dataHead.byteLength < 8 || dataHead.getUint32(4, true) !== BIN_CHUNK) return file.arrayBuffer();

  const start = jsonEnd + 8;
  dataParts.set(json, file.slice(start, start + dataHead.getUint32(0, true)));
  // parse() also takes an already parsed description; its types leave that out.
  return json as unknown as ArrayBuffer;
}

/** Loader plugin: serves the pieces of a file opened by {@link openModelFile}.
 *  One function identity, so registering it again on a loader is a no-op. */
export function readFromFilePlugin(parser: GLTFParser): GLTFLoaderPlugin {
  const json = parser.json as GltfJson;
  const data = dataParts.get(json);
  return {
    name: "bawthub-read-from-file",
    loadBufferView(index: number) {
      const view = json.bufferViews?.[index];
      if (!data || !view || view.buffer !== 0 || json.buffers?.[0]?.uri !== undefined) return null;
      const from = view.byteOffset ?? 0;
      return data.slice(from, from + (view.byteLength ?? 0)).arrayBuffer();
    },
  } as GLTFLoaderPlugin;
}
