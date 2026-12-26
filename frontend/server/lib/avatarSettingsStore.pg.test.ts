// TASK-3983: saves at the same moment keep each other's edits. Uses
// pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";

let db: PgTestDatabase | undefined;
let saveAvatarSettings: typeof import("./avatarSettingsStore").saveAvatarSettings;
let saveBoneMapping: typeof import("./avatarSettingsStore").saveBoneMapping;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t3983");
  process.env.DATABASE_URL = db.url;
  ({ saveAvatarSettings, saveBoneMapping } = await import("./avatarSettingsStore"));
});

after(async () => {
  if (skip) return;
  const { prisma } = await import("./prisma");
  await prisma.$disconnect();
  await db?.close();
});

test("saves at once, from the first one on, all land", { skip }, async () => {
  const parts = Array.from({ length: 8 }, (_, i) => `Part${i}`);
  await Promise.all(parts.map((part) => saveAvatarSettings("/m.vrm", { merge: { meshVisibility: { [part]: false } } })));
  await saveAvatarSettings("/m.vrm", { armSpaceOffset: 2, activePresetId: "p", merge: { meshVisibility: { Part0: null } } });
  const { rows } = await db!.raw.query(`SELECT "meshVisibility", "armSpaceOffset", "activePresetId" FROM "AvatarSettings"`);
  assert.deepEqual(rows, [{
    meshVisibility: Object.fromEntries(parts.slice(1).map((part) => [part, false])), armSpaceOffset: 2, activePresetId: "p",
  }]);
});

test("bones saved at once, from the first one on, all land", { skip }, async () => {
  const bones = Array.from({ length: 8 }, (_, i) => `Bone${i}`);
  const start = { mapping: { Hips: "Root" }, morphTargets: { blink: "b" } };
  const save = (merge: import("@/lib/boneMappingChange").BoneMappingChange["merge"]) =>
    saveBoneMapping("/m.glb", { rigType: "unknown", allBoneNames: null, start, merge });
  await Promise.all(bones.map((bone) => save({ mapping: { [bone]: "x" } })));
  await save({ mapping: { Bone0: null }, morphTargets: { mouthOpen: "m" } });
  const { rows } = await db!.raw.query(`SELECT "mapping", "morphTargets", "allBoneNames" FROM "BoneMapping"`);
  assert.deepEqual(rows, [{
    mapping: { Hips: "Root", ...Object.fromEntries(bones.slice(1).map((bone) => [bone, "x"])) },
    morphTargets: { blink: "b", mouthOpen: "m" }, allBoneNames: null,
  }]);
});
