import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { createPrivateIdleRoutes, PRIVATE_IDLE_MAX_BYTES, privateIdlesRoot } from "./avatar-private-idles";

/** The installation's pack lives directly in <root>/. */
function setup() {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "private-idles-")), "private-idles");
  fs.mkdirSync(root, { recursive: true });
  const app = new Hono();
  app.route("/", createPrivateIdleRoutes(() => root));
  return { app, root };
}

const get = (app: Hono, model: string) => app.request(`/api/avatar/private-idles/${model}`);

test("installed pack is served with normal app access, never cached publicly", async () => {
  const { app, root } = setup();
  fs.writeFileSync(path.join(root, "Sample Model.json"), '{"clips":[]}');
  const res = await get(app, encodeURIComponent("Sample Model"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json");
  assert.match(res.headers.get("cache-control") ?? "", /private, no-store/);
  assert.deepEqual(await res.json(), { clips: [] });
});

test("files in subfolders are never served", async () => {
  const { app, root } = setup();
  fs.mkdirSync(path.join(root, "someone"));
  fs.writeFileSync(path.join(root, "someone", "Sample.json"), "{}");
  for (const name of ["Sample", "someone%2FSample", "someone"]) {
    assert.equal((await get(app, name)).status, 404, name);
  }
});

test("missing, traversal and odd names are 404", async () => {
  const { app, root } = setup();
  fs.writeFileSync(path.join(path.dirname(root), "secret.json"), "{}");
  for (const name of ["Absent", "..%2Fsecret", "%2E%2E", ".hidden", "a%2Fb", "x%00y"]) {
    assert.equal((await get(app, name)).status, 404, name);
  }
});

test("a symlinked file is refused", async () => {
  const { app, root } = setup();
  const outside = path.join(path.dirname(root), "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "Sample.json"), "{}");
  fs.symlinkSync(path.join(outside, "Sample.json"), path.join(root, "Linked.json"));
  assert.equal((await get(app, "Linked")).status, 404);
});

test("over 12 MiB is refused", async () => {
  const { app, root } = setup();
  fs.writeFileSync(path.join(root, "Big.json"), Buffer.alloc(PRIVATE_IDLE_MAX_BYTES + 1, 32));
  assert.equal((await get(app, "Big")).status, 413);
});

test("storage root is never inside the frontend tree", () => {
  assert.equal(privateIdlesRoot({}, "/home/svc"), "/home/svc/.bawthub/private-idles");
  assert.equal(privateIdlesRoot({ AVATAR_ASSETS_DIR: "/data/avatars" }, "/x"), "/data/avatars/private-idles");
  assert.equal(privateIdlesRoot({ PRIVATE_IDLES_DIR: "/secure" }, "/x"), "/secure");
});
