import assert from "node:assert/strict";
import { test } from "node:test";
import * as THREE from "three";
import { createParticleMaps } from "./particleMaps";

type Parser = Parameters<typeof createParticleMaps>[0];

const counting = (tex: THREE.Texture) => {
  let n = 0;
  tex.addEventListener("dispose", () => { n += 1; });
  return () => n;
};
const target = () => {
  const set: THREE.Texture[] = [];
  return { set, setMap: (t: THREE.Texture) => { set.push(t); } };
};
const parserWith = (count: number, getDependency: (type: string, i: number) => unknown) =>
  ({ json: { textures: Array.from({ length: count }, () => ({})) }, getDependency }) as unknown as Parser;

test("a shared map is set on every emitter and disposed once on release", async () => {
  const tex = new THREE.Texture();
  const disposals = counting(tex);
  const maps = createParticleMaps(parserWith(1, async () => tex));
  const a = target(); const b = target();
  await Promise.all([maps.load(a, 0), maps.load(b, 0)]);
  assert.deepEqual([a.set.length, b.set.length], [1, 1]);
  maps.release();
  assert.equal(disposals(), 1);
});

test("a failed decode (loader resolves null) is ignored and release does not throw", async () => {
  const maps = createParticleMaps(parserWith(1, async () => null));
  const a = target();
  await maps.load(a, 0);
  assert.equal(a.set.length, 0);
  assert.doesNotThrow(() => maps.release());
});

test("an out-of-range or synchronously throwing texture lookup keeps the soft dot", async () => {
  let calls = 0;
  const maps = createParticleMaps(parserWith(2, () => { calls += 1; throw new TypeError("extensions of undefined"); }));
  const a = target();
  await maps.load(a, 5);
  await maps.load(a, -1);
  await maps.load(a, 0.5);
  assert.equal(calls, 0, "out-of-range indices never reach the loader");
  await maps.load(a, 1); // in range, but the loader throws before returning a promise
  assert.equal(calls, 1);
  assert.equal(a.set.length, 0);
  maps.release();
});

test("a rejected load keeps the soft dot", async () => {
  const maps = createParticleMaps(parserWith(1, () => Promise.reject(new Error("decode"))));
  const a = target();
  await maps.load(a, 0);
  assert.equal(a.set.length, 0);
});

test("textures arriving after release are disposed once, even when shared", async () => {
  const tex = new THREE.Texture();
  const disposals = counting(tex);
  let resolve!: (t: THREE.Texture) => void;
  const gate = new Promise<THREE.Texture>((r) => { resolve = r; });
  const maps = createParticleMaps(parserWith(1, () => gate));
  const a = target(); const b = target();
  const loads = [maps.load(a, 0), maps.load(b, 0)];
  maps.release();
  resolve(tex);
  await Promise.all(loads);
  assert.equal(disposals(), 1);
  assert.deepEqual([a.set.length, b.set.length], [0, 0]);
});

test("a map already released is not disposed again when a late copy arrives", async () => {
  const tex = new THREE.Texture();
  const disposals = counting(tex);
  let resolveLate!: (t: THREE.Texture) => void;
  const late = new Promise<THREE.Texture>((r) => { resolveLate = r; });
  let call = 0;
  const maps = createParticleMaps(parserWith(1, () => (call++ === 0 ? Promise.resolve(tex) : late)));
  await maps.load(target(), 0);
  const pending = maps.load(target(), 0);
  maps.release();
  resolveLate(tex);
  await pending;
  assert.equal(disposals(), 1);
});
