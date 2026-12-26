import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as THREE from "three";
import { INNER_THIGH_DEPTH_YIELD, installGarmentDepthBias, installThighYield, THIGH_DEPTH_YIELD, thighYield, type ThighBones } from "./garmentDepthBias";

const names = ["hips", "seat", "spine", "hand", "thigh", "otherThigh", "knee", "foot", "tail"] as const;
function rig() {
  const b = Object.fromEntries(names.map((n) => [n, new THREE.Bone()])) as Record<(typeof names)[number], THREE.Bone>;
  b.hips.add(b.seat, b.spine, b.thigh, b.otherThigh, b.tail);
  b.thigh.position.x = 0.1;
  b.otherThigh.position.x = -0.1;
  b.spine.add(b.hand);
  b.thigh.add(b.knee);
  b.knee.add(b.foot);
  const bones: ThighBones = { hips: b.hips, spine: b.spine, upperLegs: [b.thigh, b.otherThigh], lowerLegs: [b.knee], hands: [b.hand], feet: [b.foot] };
  b.hips.updateMatrixWorld(true);
  /** One vertex per row, each a list of [bone, weight]. Out past the hip joint unless `x` says where. */
  const mesh = (rows: [(typeof names)[number], number][][], x: number[] = []) => {
    const g = new THREE.BufferGeometry();
    const four = (f: (r: [(typeof names)[number], number] | undefined) => number) => rows.flatMap((r) => [0, 1, 2, 3].map((k) => f(r[k])));
    g.setAttribute("position", new THREE.Float32BufferAttribute(rows.flatMap((_, i) => [x[i] ?? 0.15, 0, 0]), 3));
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(four((r) => (r ? names.indexOf(r[0]) : 0)), 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(four((r) => r?.[1] ?? 0), 4));
    const m = new THREE.SkinnedMesh(g, new THREE.MeshBasicMaterial());
    m.bind(new THREE.Skeleton(names.map((n) => b[n])), new THREE.Matrix4());
    return m;
  };
  return { b, bones, mesh };
}
const vertexShader = (m: THREE.Material) => {
  const shader = { vertexShader: "#include <project_vertex>", uniforms: {} };
  m.onBeforeCompile(shader as never, null as never);
  return shader.vertexShader;
};

describe("thigh skin yields to cloth", () => {
  it("weighs hips, seat and thighs, not hands, knees or a tail", () => {
    const { bones, mesh } = rig();
    const w = thighYield(mesh([[["hips", 1]], [["seat", 1]], [["thigh", 1]], [["hand", 1]], [["knee", 1]], [["thigh", 0.25], ["knee", 0.75]], [["foot", 1]]]), bones);
    assert.deepEqual([...w!].map((m) => +(m / THIGH_DEPTH_YIELD).toFixed(4)), [1, 1, 1, 0, 0, 0.25, 0]);
    assert.equal(thighYield(mesh([[["tail", 1]], [["hips", 1]]]), bones), null);
  });

  it("lets the inner thigh yield further than the outside", () => {
    const { b, bones, mesh } = rig();
    const skin = mesh([[["thigh", 1]], [["otherThigh", 1]], [["thigh", 1]], [["thigh", 1]], [["seat", 1]], [["hand", 1]], [["foot", 1]]], [0.02, -0.05, 0.075, 0.12, 0, 0, 0]);
    b.thigh.position.x = 0.4; // a pose must not change it
    b.hips.updateMatrixWorld(true);
    const mid = (THIGH_DEPTH_YIELD + INNER_THIGH_DEPTH_YIELD) / 2;
    assert.deepEqual([...thighYield(skin, bones)!].map((m) => +m.toFixed(4)), [INNER_THIGH_DEPTH_YIELD, INNER_THIGH_DEPTH_YIELD, mid, THIGH_DEPTH_YIELD, THIGH_DEPTH_YIELD, 0, 0]);
  });

  it("leaves clothes the model's menu doesn't list alone", () => {
    const { bones, mesh } = rig();
    assert.equal(thighYield(mesh([[["thigh", 1]], [["knee", 1]]]), bones), null); // trousers
    assert.equal(thighYield(mesh([[["spine", 1]], [["hand", 1]]]), bones), null); // gloves
    assert.equal(thighYield(mesh([[["spine", 1]], [["thigh", 1]], [["hand", 1]]]), bones), null); // a long-sleeved dress
    assert.equal(thighYield(mesh([[["thigh", 1]], [["foot", 1]]]), bones), null); // tights
  });

  it("judges a body cut into pieces whole, and no other mesh with it", () => {
    const { b, bones, mesh } = rig();
    const node = new THREE.Group();
    const rest = mesh([[["thigh", 1]], [["hand", 1]], [["foot", 1]]]), patch = mesh([[["thigh", 1]]]), stocking = mesh([[["thigh", 1]]]);
    patch.geometry.userData = { bawthubTileOf: 0, bawthubPrimCount: 2 };
    node.add(rest, stocking, patch);
    const scene = new THREE.Group();
    scene.add(b.hips, node);
    installThighYield(scene, [], bones);
    const yields = (m: THREE.Mesh) => m.geometry.getAttribute("bawthubYield")?.array[0];
    assert.equal(yields(patch), yields(rest)); // the same point on both sides of the cut
    assert.ok(yields(patch) > 0);
    assert.equal(yields(stocking), undefined);
  });

  it("changes only skin, keeps clothes biased, and undoes cleanly", () => {
    const { b, bones, mesh } = rig();
    const skin = mesh([[["thigh", 1]], [["hand", 1]], [["foot", 1]]]), skirt = mesh([[["thigh", 1]]]);
    const shared = new THREE.Mesh(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0], 3)), skin.material);
    const scene = new THREE.Group();
    scene.add(b.hips, skin, skirt, shared);
    const unbias = installGarmentDepthBias([skirt]);
    const unyield = installThighYield(scene, [skirt], bones);
    assert.match(vertexShader(skin.material as THREE.Material), /attribute float bawthubYield;[^]*\* bawthubYield;/);
    assert.match(vertexShader(skirt.material as THREE.Material), /\* -0\.0150;/);
    assert.equal(skirt.geometry.getAttribute("bawthubYield"), undefined);
    assert.deepEqual([...shared.geometry.getAttribute("bawthubYield").array], [0]);
    unyield();
    unbias();
    for (const m of [skin, skirt]) assert.equal(vertexShader(m.material as THREE.Material), "#include <project_vertex>");
    for (const m of [skin, shared]) assert.equal(m.geometry.getAttribute("bawthubYield"), undefined);
  });
});
