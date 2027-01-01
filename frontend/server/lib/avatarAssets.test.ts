import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Hono } from "hono";
import { ruleGuard } from "../middleware/routeGuard";
import { AVATAR_FILE_RULE } from "./auth/routeRules";
import { setRequestUser } from "./identity/requestUser";
import {
  onAvatarFiles, resolveAvatarAssetPath, seedStarterAvatars, seedStarterGestures, serveAvatarAsset, STARTER_GESTURES, STARTER_MARKER,
} from "./avatarAssets";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "avatar-assets-"));
fs.mkdirSync(path.join(root, "models"), { recursive: true });
fs.writeFileSync(path.join(root, "models", "Sample.vrm"), "glTF");
fs.writeFileSync(path.join(root, "model-names.json"), "{}");

test("resolves only avatar asset paths inside the root", () => {
  assert.equal(resolveAvatarAssetPath("/models/Sample.vrm", root), path.join(root, "models", "Sample.vrm"));
  assert.equal(resolveAvatarAssetPath("/model-names.json", root), path.join(root, "model-names.json"));
  assert.equal(resolveAvatarAssetPath("/index.html", root), null);
  assert.equal(resolveAvatarAssetPath("/models/../../etc/passwd", root), null);
  assert.equal(resolveAvatarAssetPath("/models/%2e%2e/%2e%2e/etc/passwd", root), null);
  assert.equal(resolveAvatarAssetPath("/models/%E0%A4%A", root), null);
  // TASK-3583: a public prefix can't step into a sibling folder of the root.
  for (const p of ["/models/../private-idles/owner/Sample.json", "/models/..%2Fprivate-idles%2Fowner%2FSample.json",
    "/model-photos/../models/Sample.vrm", "/models/../model-names.json"]) {
    assert.equal(resolveAvatarAssetPath(p, root), null, p);
  }
});

test("a symlink in a public folder can't reach private-idles", async () => {
  process.env.AVATAR_ASSETS_DIR = root;
  fs.mkdirSync(path.join(root, "private-idles", "owner"), { recursive: true });
  fs.writeFileSync(path.join(root, "private-idles", "owner", "Sample.json"), "{}");
  fs.symlinkSync(path.join(root, "private-idles", "owner", "Sample.json"), path.join(root, "models", "Idle.json"));
  const app = new Hono();
  app.get("*", async (c, next) => serveAvatarAsset(c) ?? next());
  assert.equal((await app.request("/models/Idle.json")).status, 404);
});

test("a public folder that is itself a symlink out of the root serves nothing", async () => {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "linked-root-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "outside-models-"));
  fs.writeFileSync(path.join(outside, "Sample.vrm"), "glTF");
  fs.symlinkSync(outside, path.join(other, "models"));
  const saved = process.env.AVATAR_ASSETS_DIR;
  process.env.AVATAR_ASSETS_DIR = other;
  try {
    const app = new Hono();
    app.get("*", async (c, next) => serveAvatarAsset(c) ?? next());
    assert.equal((await app.request("/models/Sample.vrm")).status, 404);
  } finally {
    process.env.AVATAR_ASSETS_DIR = saved;
  }
});

test("serves files, 404s missing ones and passes other paths through", async () => {
  process.env.AVATAR_ASSETS_DIR = root;
  const app = new Hono();
  app.get("*", async (c, next) => serveAvatarAsset(c) ?? next());
  app.get("*", (c) => c.html("<html>spa</html>"));

  const ok = await app.request("/models/Sample.vrm");
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "model/gltf-binary");
  assert.equal(await ok.text(), "glTF");

  const missing = await app.request("/models/Missing.vrm");
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /not found/);

  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "outside-")), "secret.vrm");
  fs.writeFileSync(outside, "secret");
  fs.symlinkSync(outside, path.join(root, "models", "Link.vrm"));
  assert.equal((await app.request("/models/Link.vrm")).status, 404);

  const spa = await app.request("/tools/avatar");
  assert.equal(await spa.text(), "<html>spa</html>");
  delete process.env.AVATAR_ASSETS_DIR;
});

function starterSource(): string {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), "starter-avatars-"));
  fs.mkdirSync(path.join(src, "models", "motion"), { recursive: true });
  fs.mkdirSync(path.join(src, "model-photos"), { recursive: true });
  fs.writeFileSync(path.join(src, "models", "Starter.vrm"), "starter");
  fs.writeFileSync(path.join(src, "models", "motion", "Starter.json"), "{}");
  fs.writeFileSync(path.join(src, "model-photos", "Starter.jpg"), "jpg");
  return src;
}

test("seeding fills an empty assets folder", () => {
  const src = starterSource();
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "assets-empty-"));
  const { copied } = seedStarterAvatars(src, dest);
  assert.deepEqual(copied, ["model-photos/Starter.jpg", "models/Starter.vrm", "models/motion/Starter.json"]);
  assert.equal(fs.readFileSync(path.join(dest, "models", "Starter.vrm"), "utf8"), "starter");
  assert.equal(fs.readFileSync(path.join(dest, "models", "motion", "Starter.json"), "utf8"), "{}");
  const marker = JSON.parse(fs.readFileSync(path.join(dest, STARTER_MARKER), "utf8"));
  assert.deepEqual(marker.seeded, copied);
  assert.ok(!fs.readdirSync(path.join(dest, "models")).some((f) => f.includes(".seeding-")));
  // A second start copies nothing.
  assert.deepEqual(seedStarterAvatars(src, dest).copied, []);
});

test("seeding never overwrites a file the install already has", () => {
  const src = starterSource();
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "assets-existing-"));
  fs.mkdirSync(path.join(dest, "models"), { recursive: true });
  fs.writeFileSync(path.join(dest, "models", "Starter.vrm"), "operator's edit");
  const { copied, skipped } = seedStarterAvatars(src, dest);
  assert.ok(skipped.includes("models/Starter.vrm"));
  assert.ok(!copied.includes("models/Starter.vrm"));
  assert.equal(fs.readFileSync(path.join(dest, "models", "Starter.vrm"), "utf8"), "operator's edit");
  // The existing file counts as seeded, so deleting it later sticks.
  fs.unlinkSync(path.join(dest, "models", "Starter.vrm"));
  assert.deepEqual(seedStarterAvatars(src, dest).copied, []);
  assert.ok(!fs.existsSync(path.join(dest, "models", "Starter.vrm")));
});

test("a file installed while seeding copies is kept, not replaced", (t) => {
  const src = starterSource();
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "assets-race-"));
  const realCopy = fs.copyFileSync;
  t.mock.method(fs, "copyFileSync", (from: fs.PathLike, to: fs.PathLike, mode?: number) => {
    realCopy(from, to, mode);
    // The operator installs their own model between the check and the publish.
    if (String(to).includes(`Starter.vrm.seeding-`)) fs.writeFileSync(path.join(dest, "models", "Starter.vrm"), "operator's model");
  });
  const { copied, skipped } = seedStarterAvatars(src, dest);
  assert.equal(fs.readFileSync(path.join(dest, "models", "Starter.vrm"), "utf8"), "operator's model");
  assert.ok(skipped.includes("models/Starter.vrm") && !copied.includes("models/Starter.vrm"));
  assert.ok(!fs.readdirSync(path.join(dest, "models")).some((f) => f.includes(".seeding-")));
});

test("a mount without hard links fails before touching the final path", (t) => {
  const src = starterSource();
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "assets-nolink-"));
  t.mock.method(fs, "linkSync", () => {
    throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
  });
  assert.throws(() => seedStarterAvatars(src, dest), /atomically/);
  // Nothing at any final path, no temp residue, no marker.
  const left = (fs.readdirSync(dest, { recursive: true }) as string[])
    .filter((f) => fs.statSync(path.join(dest, f)).isFile());
  assert.deepEqual(left, []);
});

test("a starter the operator deleted is not seeded again", () => {
  const src = starterSource();
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "assets-deleted-"));
  seedStarterAvatars(src, dest);
  fs.unlinkSync(path.join(dest, "models", "Starter.vrm"));
  assert.deepEqual(seedStarterAvatars(src, dest).copied, []);
  assert.ok(!fs.existsSync(path.join(dest, "models", "Starter.vrm")));
  // A starter added in a later release is still seeded.
  fs.writeFileSync(path.join(src, "models", "Later.vrm"), "later");
  assert.deepEqual(seedStarterAvatars(src, dest).copied, ["models/Later.vrm"]);
});

function gestureTable(names: string[] = []) {
  return {
    names,
    count: async () => names.length,
    createMany: async ({ data }: { data: { name: string }[] }) => {
      names.push(...data.map((d) => d.name));
      return { count: data.length };
    },
  };
}

test("an empty gesture catalog is filled once, and deleted gestures stay deleted", async () => {
  const src = starterSource();
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "assets-gestures-"));
  seedStarterAvatars(src, dest);
  const table = gestureTable();
  assert.equal(await seedStarterGestures(table, dest), STARTER_GESTURES.length);
  table.names.length = 0;
  assert.equal(await seedStarterGestures(table, dest), 0);
  assert.deepEqual(table.names, []);
  // Both seeders share the marker without losing each other's entries.
  assert.deepEqual(seedStarterAvatars(src, dest).copied, []);
  assert.equal(await seedStarterGestures(table, dest), 0);
});

test("an existing gesture catalog is left alone", async () => {
  const table = gestureTable(["My Gesture"]);
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "assets-gestures-own-"));
  assert.equal(await seedStarterGestures(table, dest), 0);
  assert.deepEqual(table.names, ["My Gesture"]);
});

test("every starter gesture is a clip in each shipped motion file", () => {
  const dir = path.join(import.meta.dirname, "../../starter-avatars/models/motion");
  for (const file of fs.readdirSync(dir)) {
    const clips = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")).clips.map((c: { name: string }) => c.name);
    for (const g of STARTER_GESTURES) assert.ok(clips.includes(g.name.replace(/ /g, "_")), `${file}: ${g.name}`);
  }
});

const shipped = path.join(import.meta.dirname, "../../starter-avatars");
const starterModels = fs.readdirSync(path.join(shipped, "models")).filter((f) => f.endsWith(".vrm"));

test("every shipped starter model has a photo and may be redistributed", () => {
  assert.ok(starterModels.includes("BawtHubMan.vrm"));
  for (const file of starterModels) {
    assert.ok(fs.existsSync(path.join(shipped, "model-photos", file.replace(/vrm$/, "jpg"))), `${file} has no photo`);
    const glb = fs.readFileSync(path.join(shipped, "models", file));
    const { meta } = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12))).extensions.VRMC_vrm;
    // VRM reads a missing field as "only the author, no redistribution".
    assert.equal(meta.allowRedistribution, true, file);
    assert.equal(meta.avatarPermission, "everyone", file);
    assert.equal(meta.modification, "allowModificationRedistribution", file);
    assert.ok(meta.copyrightInformation && meta.otherLicenseUrl, file);
  }
});

test("a new shipped starter reaches an existing install without touching what's there", () => {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "assets-upgrade-"));
  const all = seedStarterAvatars(shipped, dest).copied;
  const added = ["model-photos/BawtHubMale.jpg", "models/BawtHubMale.vrm"];
  assert.ok(added.every((f) => all.includes(f)));
  // As an install from before the new starter: its files and marker entries are absent, and one model was edited.
  for (const f of added) fs.unlinkSync(path.join(dest, f));
  const marker = path.join(dest, STARTER_MARKER);
  const state = JSON.parse(fs.readFileSync(marker, "utf8"));
  fs.writeFileSync(marker, JSON.stringify({ ...state, seeded: all.filter((f) => !added.includes(f)) }));
  fs.writeFileSync(path.join(dest, "models/BawtHubWoman.vrm"), "operator's edit");
  assert.deepEqual(seedStarterAvatars(shipped, dest).copied, added);
  assert.equal(fs.readFileSync(path.join(dest, "models/BawtHubWoman.vrm"), "utf8"), "operator's edit");
  fs.rmSync(dest, { recursive: true });
});

test("seeding is a no-op without a starter folder", () => {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), "assets-nostarter-"));
  assert.deepEqual(seedStarterAvatars(path.join(dest, "missing"), dest), { copied: [], skipped: [] });
  assert.ok(!fs.existsSync(path.join(dest, STARTER_MARKER)));
});

test("guarded, avatar files need a user however the path is spelled; pages don't", async () => {
  process.env.AVATAR_ASSETS_DIR = root;
  const app = new Hono();
  app.use("*", async (c, next) => {
    if (c.req.header("x-test-user")) setRequestUser(c, { id: "alice", email: null, via: "session" });
    await next();
  });
  app.use("*", onAvatarFiles(ruleGuard(AVATAR_FILE_RULE)));
  app.get("*", async (c, next) => serveAvatarAsset(c) ?? next());
  app.get("*", (c) => c.html("<html>spa</html>"));
  for (const path of ["/models/Sample.vrm", "/%6Dodels/Sample.vrm", "/model-names.json"]) {
    assert.equal((await app.request(path)).status, 401, path);
    assert.equal((await app.request(path, { headers: { "x-test-user": "1" } })).status, 200, path);
  }
  assert.equal((await app.request("/chat/helper")).status, 200);
});
