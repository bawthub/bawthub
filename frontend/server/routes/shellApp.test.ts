import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createAssetLinksRoutes, createShellAppRoutes } from "./shellApp";

async function apkDir(t: test.TestContext, meta: unknown, apk = "bawthub-release.apk") {
  const dir = await mkdtemp(path.join(tmpdir(), "shell-app-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, "app.json"), JSON.stringify(meta));
  await writeFile(path.join(dir, apk), "PK-apk-bytes");
  return dir;
}

test("offers and serves the built APK", async (t) => {
  const dir = await apkDir(t, { apk: "bawthub-release.apk", versionName: "0.2.0", versionCode: 3, builtAt: "2026-12-09T00:00:00Z" });
  const app = createShellAppRoutes({ BAWTHUB_ANDROID_APK_DIR: dir } as NodeJS.ProcessEnv);
  const info = await (await app.request("/api/shell/app")).json();
  assert.deepEqual(info, { available: true, versionName: "0.2.0", versionCode: 3, builtAt: "2026-12-09T00:00:00Z", size: 12 });
  const res = await app.request("/api/shell/app/download");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/vnd.android.package-archive");
  assert.match(res.headers.get("content-disposition") ?? "", /BawtHub-0\.2\.0\.apk/);
  assert.equal(await res.text(), "PK-apk-bytes");
});

test("offers nothing when unset, missing or pointing outside the directory", async (t) => {
  assert.deepEqual(await (await createShellAppRoutes({} as NodeJS.ProcessEnv).request("/api/shell/app")).json(), { available: false });
  const dir = await apkDir(t, { apk: "../etc/passwd.apk", versionName: "1" });
  const app = createShellAppRoutes({ BAWTHUB_ANDROID_APK_DIR: dir } as NodeJS.ProcessEnv);
  assert.deepEqual(await (await app.request("/api/shell/app")).json(), { available: false });
  assert.equal((await app.request("/api/shell/app/download")).status, 404);
});

test("publishes Digital Asset Links for the built app only", async (t) => {
  const fp = Array.from({ length: 32 }, () => "AB").join(":");
  const dir = await apkDir(t, { apk: "bawthub-release.apk", versionName: "1", packageName: "com.bawthub.app", certSha256: [fp, "junk"] });
  const res = await createAssetLinksRoutes({ BAWTHUB_ANDROID_APK_DIR: dir } as NodeJS.ProcessEnv).request("/.well-known/assetlinks.json");
  assert.equal(res.status, 200);
  const body = (await res.json()) as { relation: string[]; target: unknown }[];
  // get_login_creds lets the app's WebView use the site's passkeys.
  assert.deepEqual(body[0].relation, ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"]);
  assert.deepEqual(body[0].target, { namespace: "android_app", package_name: "com.bawthub.app", sha256_cert_fingerprints: [fp] });
  const none = await createAssetLinksRoutes({} as NodeJS.ProcessEnv).request("/.well-known/assetlinks.json");
  assert.equal(none.status, 404);
});
