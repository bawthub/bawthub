import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, mock, test } from "node:test";
import { Hono } from "hono";
import { createUserDirectory } from "../lib/identity/userDirectory";
import { createUserGuard, type SessionSource } from "../lib/identity/userGuard";
import { LIVE2D_MODELS_URL, live2dModelAssetRoutes } from "./live2d-model-assets";

const catalog = "/api/avatar/live2d-models";
const base = fs.mkdtempSync(path.join(os.tmpdir(), "l2d-models-"));
const root = path.join(base, "mount");
const picker = { headers: { cookie: "bawthub-subject=viewer" } };
const session: SessionSource = {
  sessionUser: async () => ({ status: "user", user: { entityId: "viewer", email: null, role: "user" } }),
};
const noSession: SessionSource = { sessionUser: async () => ({ status: "none" }) };
const descriptor = { FileReferences: { Moc: "vt.moc3", Textures: ["texture file.png"] } };
const texture = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
let catalogRoutes: typeof import("./remaining").live2dModelCatalogRoutes;

function write(rel: string, body: unknown) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function fixture(directory = root, sessions: SessionSource | null = null, policy = "selected-subject") {
  const app = new Hono();
  const users = createUserDirectory(async () => new Set(["viewer"]));
  const guard = createUserGuard(users, { BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY: policy }, sessions, () => ["127.0.0.1"]);
  app.use("/api/*", guard);
  app.use(`${LIVE2D_MODELS_URL}/*`, guard);
  app.route("/", catalogRoutes(directory));
  app.route("/", live2dModelAssetRoutes(directory));
  app.get("*", (c) => c.html("<p>SPA fixture</p>"));
  return app;
}

before(async () => {
  write("vt/vt.model3.json", descriptor);
  write("vt/texture file.png", texture);
  write("vt/Angry.exp3.json", {});
  write("vt/EXP3/blush.exp3.json", {});
  write("vt/active.svg", "not served");
  write("vt/.hidden/value.json", {});
  write("rich/runtime/rich.model3.json", { FileReferences: { Expressions: [{ Name: "Sad", File: "expressions/Sad.exp3.json" }] } });
  write("rich/runtime/expressions/Sad.exp3.json", {});
  fs.writeFileSync(path.join(base, "outside.json"), "{}");
  fs.symlinkSync(path.join(base, "outside.json"), path.join(root, "vt/escape.json"));
  fs.symlinkSync(base, path.join(root, "vt/escape-dir"));
  mock.module("../lib/prisma", { namedExports: { prisma: {} } });
  ({ live2dModelCatalogRoutes: catalogRoutes } = await import("./remaining"));
});

after(() => fs.rmSync(base, { recursive: true, force: true }));

test("unreferenced expression files are relative to the descriptor; referenced ones are not repeated", async () => {
  const res = await fixture().request(catalog, picker);
  assert.equal(res.status, 200);
  const models = await res.json() as { name: string; expressionFiles: string[] }[];
  const byName = Object.fromEntries(models.map((m) => [m.name, m.expressionFiles]));
  assert.deepEqual(byName.vt, ["Angry.exp3.json", "EXP3/blush.exp3.json"]);
  assert.deepEqual(byName.rich, []);
});

test("signed-in and DEV picker browsers get the descriptor and nested texture from the catalog root", async () => {
  for (const [app, init] of [[fixture(root, session), undefined], [fixture(), picker]] as const) {
    const list = await app.request(catalog, init);
    assert.equal(list.status, 200);
    const models = await list.json() as { name: string; path: string }[];
    const url = models.find((m) => m.name === "vt")!.path;
    assert.equal(url, `${LIVE2D_MODELS_URL}/vt/vt.model3.json`);
    const model = await app.request(url, init);
    assert.equal(model.status, 200);
    assert.equal(model.headers.get("cache-control"), "no-store");
    assert.equal(model.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(model.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(await model.json(), descriptor);
    const head = await app.request(url, { ...init, method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), String(Buffer.byteLength(JSON.stringify(descriptor))));
    assert.equal(await head.text(), "");
    const asset = await app.request(`${LIVE2D_MODELS_URL}/vt/texture%20file.png?version=1`, init);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()), texture);
  }
});

test("anonymous requests cannot get the catalog or asset, including in sessions-off anonymous mode", async () => {
  for (const app of [fixture(), fixture(root, noSession), fixture(root, null, "anonymous")]) {
    assert.equal((await app.request(catalog)).status, 401);
    assert.equal((await app.request(`${LIVE2D_MODELS_URL}/vt/vt.model3.json`)).status, 401);
  }
});

test("absent mount lists no models; missing, unsafe and active assets never get SPA fallback", async () => {
  const missing = fixture(path.join(base, "absent"));
  const list = await missing.request(catalog, picker);
  assert.equal(list.status, 200);
  assert.deepEqual(await list.json(), []);
  assert.equal((await missing.request(`${LIVE2D_MODELS_URL}/vt/vt.model3.json`, picker)).status, 404);
  const app = fixture();
  for (const file of ["", "vt/absent.png", "vt/active.svg", "vt/%2Ehidden/value.json", "vt/escape.json", "vt/escape-dir/outside.json", "vt/%2foutside.json", "vt/%5Coutside.json", "vt/%00.json", "vt/%.json"]) {
    const res = await app.request(`${LIVE2D_MODELS_URL}/${file}`, picker);
    assert.equal(res.status, 404, file);
    assert.doesNotMatch(await res.text(), /SPA fixture/);
  }
  assert.equal(await (await app.request("/home")).text(), "<p>SPA fixture</p>");
});
