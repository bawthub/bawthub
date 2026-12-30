import assert from "node:assert/strict";
import { test } from "node:test";
import { readPhysicsProfile } from "./profilePhysics";

const ok = {
  version: 1,
  colliders: [{ id: "head", bone: "head", shape: "sphere", offset: [0, 0.07, 0], radius: 0.09 }],
  chains: [{ roots: ["HairRoot"], settings: { stiffness: 2.5, dragForce: 0.5 }, colliders: ["head"],
    overrides: [{ match: "bang", settings: { stiffness: 4.5, dragForce: 0.65 } }] }],
};

test("a model without a physics block gets none", () => {
  assert.equal(readPhysicsProfile({}), null);
  assert.equal(readPhysicsProfile(null), null);
  assert.equal(readPhysicsProfile({ extras: { bawthubStyle: {} } }), null);
});

test("a valid block is read", () => {
  assert.deepEqual(readPhysicsProfile({ extras: { bawthubPhysics: ok } }), ok);
});

test("malformed blocks are rejected, not half-applied", () => {
  const bad = (p: unknown) => assert.equal(readPhysicsProfile({ extras: { bawthubPhysics: p } }), null);
  bad({ ...ok, version: 2 });
  bad({ ...ok, chains: [] });
  bad({ ...ok, chains: [{ roots: ["x"], settings: { stiffness: "2" , dragForce: 0.5 } }] });
  bad({ ...ok, chains: [{ ...ok.chains[0], overrides: [{ match: "(", settings: ok.chains[0].settings }] }] });
  bad({ ...ok, colliders: [{ id: "c", bone: "head", shape: "box", radius: 1 }] });
  bad({ ...ok, colliders: [{ id: "c", bone: "head", shape: "sphere", radius: 1, offset: [0, 1] }] });
});

test("wrong-typed lists are rejected instead of throwing", () => {
  const bad = (p: unknown) => assert.equal(readPhysicsProfile({ extras: { bawthubPhysics: p } }), null);
  bad({ ...ok, colliders: {} });
  bad({ ...ok, chains: [{ ...ok.chains[0], overrides: {} }] });
  bad({ ...ok, chains: [{ ...ok.chains[0], colliders: "head" }] });
  bad({ ...ok, chains: [{ ...ok.chains[0], colliders: ["nope"] }] });
  bad({ ...ok, chains: [{ ...ok.chains[0], overrides: [{ match: "x", settings: ok.chains[0].settings, colliders: "head" }] }] });
  bad({ ...ok, colliders: [{ ...ok.colliders[0], radius: 0 }] });
});

test("joints are built on sanitized node names, at the scene's scale, and dispose restores bones", async () => {
  const THREE = await import("three");
  const { ProfilePhysics } = await import("./profilePhysics");
  const scene = new THREE.Group();
  const head = new THREE.Bone(); head.name = "Head"; scene.add(head);
  // GLTFLoader turns "Soft.L" into "SoftL".
  const soft = new THREE.Bone(); soft.name = THREE.PropertyBinding.sanitizeNodeName("Soft.L"); head.add(soft);
  const tip = new THREE.Bone(); tip.name = "SoftL_end"; tip.position.set(0, -0.1, 0); soft.add(tip);
  scene.scale.setScalar(2);
  const vrm = { scene, humanoid: { getRawBoneNode: (n: string) => (n === "head" ? head : null) } } as never;
  const profile = readPhysicsProfile({ extras: { bawthubPhysics: {
    version: 1,
    colliders: [{ id: "h", bone: "head", shape: "sphere", radius: 0.05 }],
    chains: [{ roots: ["Soft.L"], single: true, settings: { stiffness: 2, dragForce: 0.5, hitRadius: 0.01 }, colliders: ["h"] }],
  } } })!;
  const p = new ProfilePhysics(vrm, profile);
  assert.equal(p.jointCount, 1);
  assert.equal(p.scale, 2);
  const j = [...p.manager.joints][0];
  assert.equal(j.settings.hitRadius, 0.02);
  assert.equal(soft.matrixAutoUpdate, false);
  p.dispose();
  assert.equal(soft.matrixAutoUpdate, true);
  assert.equal(head.children.length, 1);
});

/** Each joint's collider radii, by its bone name. */
function radiiByJoint(p: { manager: { joints: Set<unknown> } }) {
  const out: Record<string, number[]> = {};
  for (const j of p.manager.joints as Set<{ bone: { name: string }; colliderGroups: { colliders: { shape: { radius: number } }[] }[] }>) {
    out[j.bone.name] = j.colliderGroups.flatMap((g) => g.colliders.map((c) => c.shape.radius));
  }
  return out;
}

test("a strand resting inside a collider gets its own smaller copy; other strands and fit:false keep full size", async () => {
  const THREE = await import("three");
  const { ProfilePhysics } = await import("./profilePhysics");
  assert.equal(readPhysicsProfile({ extras: { bawthubPhysics: { ...ok, colliders: [{ ...ok.colliders[0], fit: "no" }] } } }), null);
  const scene = new THREE.Group();
  const hips = new THREE.Bone(); hips.name = "Hips"; scene.add(hips);
  // "Near" rests 5 cm from the collider centre; "Far" hangs 30 cm away.
  const near = new THREE.Bone(); near.name = "Near"; near.position.set(0, 0.2, 0); hips.add(near);
  const nearTip = new THREE.Bone(); nearTip.name = "Near_end"; nearTip.position.set(0, -0.15, 0); near.add(nearTip);
  const far = new THREE.Bone(); far.name = "Far"; far.position.set(0.3, 0.2, 0); hips.add(far);
  const farTip = new THREE.Bone(); farTip.name = "Far_end"; farTip.position.set(0, -0.15, 0); far.add(farTip);
  const vrm = { scene, humanoid: { getRawBoneNode: (n: string) => (n === "hips" ? hips : null) } } as never;
  const profile = readPhysicsProfile({ extras: { bawthubPhysics: {
    version: 1,
    colliders: [
      { id: "fitted", bone: "hips", shape: "sphere", radius: 0.1 },
      { id: "fixed", bone: "hips", shape: "sphere", radius: 0.1, fit: false },
    ],
    chains: [{ roots: ["Near", "Far"], includeRoot: true, settings: { stiffness: 1, dragForce: 0.4, hitRadius: 0.01 }, colliders: ["fitted", "fixed"] }],
  } } })!;
  const p = new ProfilePhysics(vrm, profile);
  const r = radiiByJoint(p);
  assert.ok(r.Near[0] < 0.05, `the resting strand's copy should clear its 5 cm tail, got ${r.Near[0]}`);
  assert.equal(r.Near[1], 0.1, "fit:false is never copied");
  assert.deepEqual(r.Far, [0.1, 0.1], "a strand clear of the collider keeps the full size");
  p.dispose();
  assert.equal(hips.children.filter((c) => !(c instanceof THREE.Bone)).length, 0, "dispose removes the copies too");
});

test("colliders are fitted in the rest pose, not the pose of the first frame, and that pose is kept", async () => {
  const THREE = await import("three");
  const { ProfilePhysics } = await import("./profilePhysics");
  const scene = new THREE.Group();
  const chest = new THREE.Bone(); chest.name = "Chest"; scene.add(chest);
  const arm = new THREE.Bone(); arm.name = "Arm"; arm.position.set(0.15, 0, 0); chest.add(arm);
  const hair = new THREE.Bone(); hair.name = "Hair"; hair.position.set(0.3, 0.1, 0); chest.add(hair);
  const tip = new THREE.Bone(); tip.name = "Hair_end"; tip.position.set(0, -0.15, 0); hair.add(tip);
  // First frame: the animation has swung the arm right under the hair.
  const posed = new THREE.Vector3(0.3, -0.05, 0);
  arm.position.copy(posed);
  const humanoid = {
    humanBones: { chest: { node: chest }, leftUpperArm: { node: arm } },
    getRawBoneNode: (n: string) => (n === "leftUpperArm" ? arm : n === "chest" ? chest : null),
    getNormalizedBoneNode: (n: string) => (n === "leftUpperArm" ? arm : n === "chest" ? chest : null),
    resetNormalizedPose: () => { arm.position.set(0.15, 0, 0); },
    update: () => {},
  };
  const profile = readPhysicsProfile({ extras: { bawthubPhysics: {
    version: 1,
    colliders: [{ id: "arm", bone: "leftUpperArm", shape: "sphere", radius: 0.04 }],
    chains: [{ roots: ["Hair"], includeRoot: true, settings: { stiffness: 1, dragForce: 0.4, hitRadius: 0.01 }, colliders: ["arm"] }],
  } } })!;
  const p = new ProfilePhysics({ scene, humanoid } as never, profile);
  assert.deepEqual(radiiByJoint(p).Hair, [0.04], "the arm was away from the hair at rest, so the collider keeps its size");
  assert.ok(arm.position.equals(posed), "the animated pose is put back");
  p.dispose();
});

test("a gated chain is held at rest while its morph is on and swings when it is off", async () => {
  const THREE = await import("three");
  const { ProfilePhysics } = await import("./profilePhysics");
  assert.equal(readPhysicsProfile({ extras: { bawthubPhysics: { ...ok, chains: [{ ...ok.chains[0], gate: { morph: 1 } }] } } }), null);
  const scene = new THREE.Group();
  const head = new THREE.Bone(); head.name = "Head"; scene.add(head);
  const hair = new THREE.Bone(); hair.name = "Hair"; head.add(hair);
  const tip = new THREE.Bone(); tip.name = "Hair_end"; tip.position.set(0, -0.1, 0); hair.add(tip);
  const geo = new THREE.BufferGeometry();
  const mesh = new THREE.Mesh(geo); mesh.name = "Hair-Mesh";
  mesh.morphTargetDictionary = { Short: 0 }; mesh.morphTargetInfluences = [1];
  scene.add(mesh);
  const vrm = { scene, humanoid: { getRawBoneNode: () => null } } as never;
  const profile = readPhysicsProfile({ extras: { bawthubPhysics: {
    version: 1,
    chains: [{ roots: ["Hair"], includeRoot: true, settings: { stiffness: 0.5, dragForce: 0.1 }, gate: { morph: "Short", mesh: "Hair-Mesh" } }],
  } } })!;
  const p = new ProfilePhysics(vrm, profile);
  assert.equal(p.jointCount, 2);
  const swing = () => {
    p.reset();
    for (let i = 0; i < 20; i++) { head.position.x = i * 0.02; head.updateMatrixWorld(true); p.update(1 / 60); }
    return 1 - Math.abs(hair.quaternion.w);
  };
  assert.equal(swing(), 0);
  mesh.morphTargetInfluences[0] = 0;
  assert.ok(swing() > 1e-4);
  head.position.x = 0;
  p.dispose();
});

test("crossing the gate mid-swing eases instead of snapping", async () => {
  const THREE = await import("three");
  const { ProfilePhysics } = await import("./profilePhysics");
  for (const bad of [{ morph: "" }, { morph: " " }, { morph: "Short", mesh: "" }]) {
    assert.equal(readPhysicsProfile({ extras: { bawthubPhysics: { ...ok, chains: [{ ...ok.chains[0], gate: bad }] } } }), null);
  }
  const build = (gate: boolean) => {
    const scene = new THREE.Group();
    const head = new THREE.Bone(); head.name = "Head"; scene.add(head);
    const hair = new THREE.Bone(); hair.name = "Hair"; head.add(hair);
    const tip = new THREE.Bone(); tip.name = "Hair_end"; tip.position.set(0.15, 0, 0); hair.add(tip);
    const mesh = new THREE.Mesh(new THREE.BufferGeometry()); mesh.name = "Hair-Mesh";
    mesh.morphTargetDictionary = { Short: 0 }; mesh.morphTargetInfluences = [0];
    scene.add(mesh);
    const vrm = { scene, humanoid: { getRawBoneNode: () => null } } as never;
    const p = new ProfilePhysics(vrm, readPhysicsProfile({ extras: { bawthubPhysics: {
      version: 1,
      chains: [{ roots: ["Hair"], includeRoot: true, settings: { stiffness: 0.5, dragForce: 0.4, gravityPower: 1 }, ...(gate ? { gate: { morph: "Short" } } : {}) }],
    } } })!);
    return { p, head, hair, mesh };
  };
  // Largest one-frame rotation of the hair bone after it settles, under a continuous head sway.
  const run = (gate: boolean, flips: [number, number][]) => {
    const { p, head, hair, mesh } = build(gate);
    const prev = new THREE.Quaternion(); let worst = 0; let atRest = 1;
    for (let i = 0; i < 240; i++) {
      for (const [at, v] of flips) if (i === at) mesh.morphTargetInfluences![0] = v;
      head.rotation.y = 0.45 * Math.sin(i / 15); head.updateMatrixWorld(true);
      p.update(1 / 60);
      if (i > 100) worst = Math.max(worst, hair.quaternion.angleTo(prev));
      prev.copy(hair.quaternion);
      atRest = 1 - Math.abs(hair.quaternion.w);
    }
    p.dispose();
    return { worst, atRest };
  };
  // The sideways lock hangs well off rest under gravity, so a hard hold would
  // jump it ~1.1 rad in one frame (and a hard release ~0.17 rad).
  assert.ok(run(false, []).atRest > 0.1, "the free chain must hang well off rest");
  const on = run(true, [[120, 1]]);
  assert.ok(on.worst < 0.2, `turning the morph on mid-swing jumped ${on.worst} rad`);
  assert.equal(on.atRest, 0, "fully held chains sit at rest");
  const off = run(true, [[0, 1], [120, 0]]);
  assert.ok(off.worst < 0.14, `releasing mid-motion jumped ${off.worst} rad`);
});

test("a balanced chain rests at its modelled pose under strong gravity, and hangs lower when tilted", async () => {
  const THREE = await import("three");
  const { ProfilePhysics } = await import("./profilePhysics");
  const build = (balanced: boolean) => {
    const scene = new THREE.Group();
    const head = new THREE.Bone(); head.name = "Head"; scene.add(head);
    const names = ["Ear1", "Ear2", "Ear3"], bones: InstanceType<typeof THREE.Bone>[] = [];
    names.forEach((name, i) => {
      const b = new THREE.Bone(); b.name = name; b.position.set(i ? 0.15 : 0.2, i ? -0.1 : 0.2, 0);
      (bones[i - 1] ?? head).add(b); bones.push(b);
    });
    const profile = readPhysicsProfile({ extras: { bawthubPhysics: {
      version: 1,
      chains: [{ roots: ["Ear1"], includeRoot: true, skip: "Ear3", balanced, settings: { stiffness: 1, dragForce: 0.3, gravityPower: 0.4 } }],
    } } })!;
    const p = new ProfilePhysics({ scene, humanoid: null } as never, profile);
    const tip = () => { scene.updateMatrixWorld(true); return bones[2].getWorldPosition(new THREE.Vector3()); };
    const run = (n: number) => { for (let i = 0; i < n; i++) { scene.updateMatrixWorld(true); p.update(1 / 60); } };
    return { head, p, tip, run };
  };
  const plain = build(false), modelled = plain.tip();
  plain.run(240);
  assert.ok(plain.tip().distanceTo(modelled) > 0.03, "without it, this gravity makes the chain sag");

  const b = build(true);
  b.run(240);
  assert.ok(b.tip().distanceTo(modelled) < 1e-3, `settles on the modelled pose, off by ${b.tip().distanceTo(modelled)}`);
  b.head.rotation.z = 0.4;
  const rigid = b.tip();
  b.run(240);
  assert.ok(b.tip().y < rigid.y - 0.01, "tilted up, gravity pulls it below where a stiff one would be");
  b.head.rotation.z = 0;
  b.p.reset();
  assert.ok(b.tip().distanceTo(modelled) < 1e-6, "reset goes straight to the modelled pose");
  assert.equal(readPhysicsProfile({ extras: { bawthubPhysics: { ...ok, chains: [{ ...ok.chains[0], balanced: 1 }] } } }), null);
});
