import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Hono } from "hono";
import { setRequestUser, setSignInStatus } from "../lib/identity/requestUser";
import { setServiceCaller } from "../lib/identity/serviceCaller";
import { createPrivateIdleRoutes, PRIVATE_IDLE_MAX_BYTES, privateIdlesRoot } from "./avatar-private-idles";

type Who = "owner" | "proxyOwner" | "otherProxy" | "picker" | "anonymous" | "member" | "service";

/** Files are installed for the licence holder "owner" in <root>/owner/. */
function setup(who: Who) {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "private-idles-")), "private-idles");
  const dir = path.join(root, "owner");
  fs.mkdirSync(dir, { recursive: true });
  const app = new Hono();
  app.use("*", async (c, next) => {
    if (who === "owner") {
      setSignInStatus(c, "user");
      setRequestUser(c, { id: "owner", email: null, via: "session", role: "admin" });
    } else if (who === "proxyOwner") {
      setRequestUser(c, { id: "owner", email: null, via: "proxy" });
    } else if (who === "otherProxy") {
      setRequestUser(c, { id: "second-person", email: null, via: "proxy" });
    } else if (who === "picker") {
      setRequestUser(c, { id: "owner", email: null, via: "picker" });
    } else if (who === "member") {
      setSignInStatus(c, "user");
      setRequestUser(c, { id: "owner", email: null, via: "session", role: "user" });
    } else if (who === "service") {
      setRequestUser(c, { id: "owner", email: null, via: "proxy" });
      setServiceCaller(c, { kind: "bot", botId: "sample-bot", verified: true });
    } else {
      setSignInStatus(c, "none");
    }
    await next();
  });
  app.route("/", createPrivateIdleRoutes(() => root));
  return { app, root, dir };
}

const get = (app: Hono, model: string) => app.request(`/api/avatar/private-idles/${model}`);

test("licence holder gets the JSON, never cached publicly", async () => {
  const { app, dir } = setup("owner");
  fs.writeFileSync(path.join(dir, "Sample Model.json"), '{"clips":[]}');
  const res = await get(app, encodeURIComponent("Sample Model"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json");
  assert.match(res.headers.get("cache-control") ?? "", /private, no-store/);
  assert.deepEqual(await res.json(), { clips: [] });
});

test("trusted-proxy licence holder (enroll) gets it", async () => {
  const { app, dir } = setup("proxyOwner");
  fs.writeFileSync(path.join(dir, "Sample.json"), "{}");
  assert.equal((await get(app, "Sample")).status, 200);
});

test("a second verified person in enroll never reads the holder's files", async () => {
  const { app, root, dir } = setup("otherProxy");
  fs.writeFileSync(path.join(dir, "Sample.json"), "{}");
  fs.writeFileSync(path.join(root, "Sample.json"), "{}"); // no shared fallback either
  assert.equal((await get(app, "Sample")).status, 404);
});

for (const who of ["picker", "anonymous", "member", "service"] as const) {
  test(`${who} is refused even when the file exists`, async () => {
    const { app, dir } = setup(who);
    fs.writeFileSync(path.join(dir, "Sample.json"), "{}");
    assert.equal((await get(app, "Sample")).status, 403);
  });
}

test("missing, traversal and odd names are 404", async () => {
  const { app, root } = setup("owner");
  fs.writeFileSync(path.join(root, "secret.json"), "{}");
  for (const name of ["Absent", "..%2Fsecret", "%2E%2E", ".hidden", "a%2Fb", "x%00y"]) {
    assert.equal((await get(app, name)).status, 404, name);
  }
});

test("a symlinked file or user folder is refused", async () => {
  const { app, root, dir } = setup("owner");
  const outside = path.join(path.dirname(root), "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "Sample.json"), "{}");
  fs.symlinkSync(path.join(outside, "Sample.json"), path.join(dir, "Linked.json"));
  assert.equal((await get(app, "Linked")).status, 404);
  fs.rmSync(dir, { recursive: true });
  fs.symlinkSync(outside, dir);
  assert.equal((await get(app, "Sample")).status, 404);
});

test("over 12 MiB is refused", async () => {
  const { app, dir } = setup("owner");
  fs.writeFileSync(path.join(dir, "Big.json"), Buffer.alloc(PRIVATE_IDLE_MAX_BYTES + 1, 32));
  assert.equal((await get(app, "Big")).status, 413);
});

test("storage root is never inside the frontend tree", () => {
  assert.equal(privateIdlesRoot({}, "/home/svc"), "/home/svc/.bawthub/private-idles");
  assert.equal(privateIdlesRoot({ AVATAR_ASSETS_DIR: "/data/avatars" }, "/x"), "/data/avatars/private-idles");
  assert.equal(privateIdlesRoot({ PRIVATE_IDLES_DIR: "/secure" }, "/x"), "/secure");
});
