import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { androidPasskeyOrigins, createShellAppSource, parseShellAppMeta, PUBLISHED_ANDROID_RELEASE_DOWNLOADS, PUBLISHED_ANDROID_TAGS_API } from "../lib/shellAppBuild";
import { Hono } from "hono";
import { setRequestUser } from "../lib/identity/requestUser";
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
  assert.deepEqual(info, { available: true, versionName: "0.2.0", versionCode: 3, builtAt: "2026-12-09T00:00:00Z", size: 12, certSha256: [], phoneSignedIn: false });
  const res = await app.request("/api/shell/app/download");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/vnd.android.package-archive");
  assert.match(res.headers.get("content-disposition") ?? "", /BawtHub-0\.2\.0\.apk/);
  assert.equal(await res.text(), "PK-apk-bytes");
});

test("offers nothing when unset, missing or pointing outside the directory", async (t) => {
  assert.deepEqual(await (await createShellAppRoutes({ BAWTHUB_ANDROID_APP_URL: "off" } as NodeJS.ProcessEnv).request("/api/shell/app")).json(), { available: false, phoneSignedIn: false });
  const dir = await apkDir(t, { apk: "../etc/passwd.apk", versionName: "1" });
  const app = createShellAppRoutes({ BAWTHUB_ANDROID_APK_DIR: dir, BAWTHUB_ANDROID_APP_URL: "off" } as NodeJS.ProcessEnv);
  assert.deepEqual(await (await app.request("/api/shell/app")).json(), { available: false, phoneSignedIn: false });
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
  const none = await createAssetLinksRoutes({ BAWTHUB_ANDROID_APP_URL: "off" } as NodeJS.ProcessEnv).request("/.well-known/assetlinks.json");
  assert.equal(none.status, 404);
});

test("without a local build, offers and streams the published app (TASK-3057)", async () => {
  const urls: string[] = [];
  const fetcher = async (url: string) => {
    urls.push(url);
    if (url === PUBLISHED_ANDROID_TAGS_API) {
      return Response.json([
        { ref: "refs/tags/android-app" },
        { ref: "refs/tags/android-app-1.0.9" },
        { ref: "refs/tags/android-app-1.0.32" },
        { ref: "refs/tags/android-app-beta" },
      ]);
    }
    if (url.endsWith("/app.json")) return Response.json({ apk: "bawthub-android.apk", versionName: "0.3.0", versionCode: 4, size: 9 });
    return new Response("PK-remote", { headers: { "content-length": "9" } });
  };
  const env = {} as NodeJS.ProcessEnv;
  const app = createShellAppRoutes(env, createShellAppSource(env, fetcher));
  assert.deepEqual(await (await app.request("/api/shell/app")).json(),
    { available: true, versionName: "0.3.0", versionCode: 4, builtAt: null, size: 9, certSha256: [], phoneSignedIn: false });
  const res = await app.request("/api/shell/app/download");
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "PK-remote");
  const base = `${PUBLISHED_ANDROID_RELEASE_DOWNLOADS}/android-app-1.0.32`;
  assert.deepEqual(urls, [PUBLISHED_ANDROID_TAGS_API, `${base}/app.json`, `${base}/bawthub-android.apk`]);
});

test("an unreachable published app is simply not offered", async () => {
  const env = {} as NodeJS.ProcessEnv;
  const app = createShellAppRoutes(env, createShellAppSource(env, async () => { throw new Error("offline"); }));
  assert.deepEqual(await (await app.request("/api/shell/app")).json(), { available: false, phoneSignedIn: false });
  assert.equal((await app.request("/api/shell/app/download")).status, 404);
});

test("a passkey from the app names its signing certificate (TASK-3765)", () => {
  const build = parseShellAppMeta({ apk: "a.apk", certSha256: [Array.from({ length: 32 }, () => "FB").join(":")] }, 1);
  assert.deepEqual(androidPasskeyOrigins(build), ["android:apk-key-hash:-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_v7-_s"]);
  assert.deepEqual(androidPasskeyOrigins(null), []);
});

test("says whether the viewer signed in on a phone, and still offers the app when that can't be checked", async () => {
  const signedIn = async (check: (user: string) => Promise<boolean>) => {
    const app = new Hono();
    app.use("*", async (c, next) => { setRequestUser(c, { id: "casey", via: "session", email: null }); await next(); });
    app.route("/", createShellAppRoutes({ BAWTHUB_ANDROID_APP_URL: "off" } as NodeJS.ProcessEnv, undefined, check));
    return (await app.request("/api/shell/app")).json();
  };
  assert.deepEqual(await signedIn(async (user) => user === "casey"), { available: false, phoneSignedIn: true });
  assert.deepEqual(await signedIn(async () => { throw new Error("database away"); }), { available: false, phoneSignedIn: false });
});
