// Minimal binary FBX reader: mesh geometry, UV layers and blend shapes.
// Reads data only (no code runs); enough for baking morphs into a VRM copy.

import { inflateSync } from "node:zlib";

const ARRAY_TYPES = { d: [Float64Array, 8], f: [Float32Array, 4], i: [Int32Array, 4], l: [BigInt64Array, 8], b: [Uint8Array, 1] };

function readProps(buf, at, count) {
  const out = [];
  let i = at;
  for (let n = 0; n < count; n++) {
    const t = String.fromCharCode(buf[i]); i += 1;
    if (t === "S" || t === "R") {
      const len = buf.readUInt32LE(i); i += 4;
      out.push(t === "S" ? buf.toString("utf8", i, i + len) : buf.subarray(i, i + len)); i += len;
    } else if (ARRAY_TYPES[t]) {
      const len = buf.readUInt32LE(i); const enc = buf.readUInt32LE(i + 4); const bytes = buf.readUInt32LE(i + 8); i += 12;
      const raw = buf.subarray(i, i + bytes); i += bytes;
      const data = enc ? inflateSync(raw) : Buffer.from(raw);
      const [Ctor, size] = ARRAY_TYPES[t];
      if (data.length !== len * size) throw new Error(`FBX array length mismatch (${t})`);
      const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.length);
      const arr = new Ctor(ab);
      out.push(t === "l" ? Array.from(arr, Number) : arr);
    } else if (t === "Y") { out.push(buf.readInt16LE(i)); i += 2; }
    else if (t === "C") { out.push(!!buf[i]); i += 1; }
    else if (t === "I") { out.push(buf.readInt32LE(i)); i += 4; }
    else if (t === "F") { out.push(buf.readFloatLE(i)); i += 4; }
    else if (t === "D") { out.push(buf.readDoubleLE(i)); i += 8; }
    else if (t === "L") { out.push(Number(buf.readBigInt64LE(i))); i += 8; }
    else throw new Error(`FBX property type ${t} not supported`);
  }
  return out;
}

/** Parse a binary FBX into a node tree {name, props, children}. */
export function parseFbx(buf) {
  if (buf.toString("latin1", 0, 20) !== "Kaydara FBX Binary  ") throw new Error("not a binary FBX");
  const version = buf.readUInt32LE(23);
  const wide = version >= 7500;
  const head = wide ? 25 : 13;
  function readNode(i) {
    const end = wide ? Number(buf.readBigUInt64LE(i)) : buf.readUInt32LE(i);
    if (end === 0) return null;
    const count = wide ? Number(buf.readBigUInt64LE(i + 8)) : buf.readUInt32LE(i + 4);
    const plen = wide ? Number(buf.readBigUInt64LE(i + 16)) : buf.readUInt32LE(i + 8);
    const nlen = buf[i + head - 1];
    const name = buf.toString("latin1", i + head, i + head + nlen);
    const pstart = i + head + nlen;
    const props = readProps(buf, pstart, count);
    const children = [];
    let c = pstart + plen;
    while (c < end) {
      const child = readNode(c);
      if (!child) break;
      children.push(child.node);
      c = child.end;
    }
    return { node: { name, props, children }, end };
  }
  const top = [];
  let i = 27;
  while (i < buf.length - head) {
    const r = readNode(i);
    if (!r) break;
    top.push(r.node);
    i = r.end;
  }
  return top;
}

const child = (n, name) => n.children.find((c) => c.name === name);
const objName = (s) => String(s).split("\u0000")[0];

/**
 * Meshes by model name: control points, polygon corners, UV layers (per
 * corner) and blend shapes (sparse control-point deltas).
 */
export function readFbxMeshes(buf) {
  const top = parseFbx(buf);
  const objects = top.find((n) => n.name === "Objects");
  const conns = top.find((n) => n.name === "Connections");
  if (!objects || !conns) throw new Error("FBX has no Objects/Connections");
  const byId = new Map();
  for (const o of objects.children) byId.set(o.props[0], o);
  const parentsOf = new Map();
  for (const c of conns.children) {
    if (c.name !== "C") continue;
    const [, from, to] = c.props;
    if (!parentsOf.has(from)) parentsOf.set(from, []);
    parentsOf.get(from).push(to);
  }
  const ownerOf = (id, kind) => (parentsOf.get(id) ?? []).map((p) => byId.get(p)).filter((o) => o && o.name === kind);

  const meshes = new Map();
  const geoById = new Map();
  for (const g of objects.children) {
    if (g.name !== "Geometry" || g.props[2] !== "Mesh") continue;
    const verts = child(g, "Vertices")?.props[0];
    const pvi = child(g, "PolygonVertexIndex")?.props[0];
    if (!verts || !pvi) continue;
    const corners = Int32Array.from(pvi, (v) => (v < 0 ? ~v : v));
    // Polygon id per corner (a negative index closes a polygon).
    const polygon = new Int32Array(pvi.length);
    for (let k = 0, id = 0; k < pvi.length; k++) { polygon[k] = id; if (pvi[k] < 0) id++; }
    const uvs = [];
    for (const layer of g.children.filter((c) => c.name === "LayerElementUV")) {
      const idx = layer.props[0];
      const uv = child(layer, "UV")?.props[0];
      const map = child(layer, "MappingInformationType")?.props[0];
      const ref = child(layer, "ReferenceInformationType")?.props[0];
      const uvIndex = child(layer, "UVIndex")?.props[0];
      if (!uv) continue;
      const per = new Float64Array(corners.length * 2);
      for (let k = 0; k < corners.length; k++) {
        let j = map === "ByControlPoint" ? corners[k] : k;
        if (ref === "IndexToDirect" && uvIndex) j = uvIndex[j];
        per[k * 2] = uv[j * 2]; per[k * 2 + 1] = uv[j * 2 + 1];
      }
      uvs[idx] = per;
    }
    const model = ownerOf(g.props[0], "Model")[0];
    if (!model) continue;
    const mesh = { name: objName(model.props[1]).replace(/^Model::/, ""), vertices: verts, corners, polygon, uvs, shapes: new Map() };
    meshes.set(mesh.name, mesh);
    geoById.set(g.props[0], mesh);
  }
  // Shape (Geometry "Shape") -> BlendShapeChannel -> BlendShape -> Geometry.
  for (const s of objects.children) {
    if (s.name !== "Geometry" || s.props[2] !== "Shape") continue;
    const indexes = child(s, "Indexes")?.props[0];
    const deltas = child(s, "Vertices")?.props[0];
    if (!indexes || !deltas) continue;
    for (const ch of ownerOf(s.props[0], "Deformer")) {
      const shapeName = objName(ch.props[1]).replace(/^SubDeformer::/, "");
      for (const bs of ownerOf(ch.props[0], "Deformer")) {
        for (const gid of parentsOf.get(bs.props[0]) ?? []) {
          const mesh = geoById.get(gid);
          if (mesh) mesh.shapes.set(shapeName, { indexes, deltas });
        }
      }
    }
  }
  return meshes;
}
