// A small made-up VRM 0 for the packing tests: two drawn wavy sheets with a bone
// and a shape key, one mesh no node draws, and pictures of different kinds.
export async function sampleModel({ lift = 0 } = {}) {
  const { default: sharp } = await import("sharp");
  const chunks = [], bufferViews = [], accessors = [];
  let length = 0;
  const view = (bytes) => {
    bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
    const padded = Buffer.concat([bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
    chunks.push(padded); length += padded.length;
    return bufferViews.length - 1;
  };
  const accessor = (data, type, width) => {
    const componentType = data instanceof Float32Array ? 5126 : data instanceof Uint16Array ? 5123 : 5125;
    accessors.push({ bufferView: view(Buffer.from(data.buffer)), componentType, count: data.length / width, type });
    return accessors.length - 1;
  };
  const N = 24;
  const sheet = (material, wave) => {
    const at = [];
    for (let y = 0; y <= N; y++) for (let x = 0; x <= N; x++) at.push([x / N, y / N]);
    const flat = (fn) => new Float32Array(at.flatMap(fn));
    const index = [];
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const a = y * (N + 1) + x, b = a + N + 1;
      index.push(a, a + 1, b, a + 1, b + 1, b);
    }
    return {
      primitives: [{
        attributes: {
          POSITION: accessor(flat(([u, v]) => [u, v + lift, wave * Math.sin(u * 6)]), "VEC3", 3),
          NORMAL: accessor(flat(() => [0, 0, 1]), "VEC3", 3),
          TEXCOORD_0: accessor(flat(([u, v]) => [u, v]), "VEC2", 2),
          JOINTS_0: accessor(new Uint16Array(at.flatMap(() => [0, 0, 0, 0])), "VEC4", 4),
          WEIGHTS_0: accessor(flat(() => [1, 0, 0, 0]), "VEC4", 4),
        },
        indices: accessor(new Uint32Array(index), "SCALAR", 1),
        targets: [{ POSITION: accessor(flat(([u]) => [0, u * 0.1, 0]), "VEC3", 3), NORMAL: accessor(flat(() => [0, 0, 0]), "VEC3", 3) }],
        material,
      }],
      extras: { targetNames: ["JawOpen"] },
    };
  };
  const picture = async (name, r) => ({
    name, mimeType: "image/png",
    bufferView: view(await sharp({ create: { width: 16, height: 16, channels: 3, background: { r, g: 90, b: 160 } } }).png().toBuffer()),
  });
  const texture = (index) => ({ pbrMetallicRoughness: { baseColorTexture: { index } } });
  const json = {
    asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0, 1, 2] }],
    meshes: [{ name: "Body", ...sheet(0, 0.05) }, { name: "Old hair", ...sheet(1, 0.1) }, { name: "Hair", ...sheet(2, 0.02) }],
    nodes: [{ name: "Hips" }, { name: "Body", mesh: 0, skin: 0 }, { name: "Hair", mesh: 2, skin: 0 }],
    materials: [{ name: "Body", ...texture(0), normalTexture: { index: 1 } }, { name: "Old hair", ...texture(2) }, { name: "Hair", ...texture(3) }],
    textures: [{ source: 0 }, { source: 1 }, { source: 2 }, { source: 3 }],
    images: [await picture("Skin", 200), await picture("Folds", 120), await picture("Old hair", 10), await picture("Hair", 250)],
    skins: [{ joints: [0] }],
    extensionsUsed: ["VRM"],
    extensions: { VRM: {
      specVersion: "0.0", meta: {}, humanoid: { humanBones: [{ bone: "hips", node: 0 }] },
      materialProperties: ["Body", "Old hair", "Hair"].map((name) => ({ name, shader: "VRM_USE_GLTFSHADER", textureProperties: {} })),
    } },
    extras: { bawthubControls: { version: 1 } },
    accessors, bufferViews,
  };
  json.buffers = [{ byteLength: length }];
  return { json, bin: Buffer.concat(chunks) };
}
