import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Hono } from "hono";
import { resolveAvatarAssetPath, serveAvatarAsset } from "./avatarAssets";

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
