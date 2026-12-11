/**
 * TASK-2951: download the BawtHub phone app (Android APK) from Settings.
 *
 * The APK is built per install (it carries the server address) by
 * mobile/build/build-apk.sh, which writes `app.json` next to the APK:
 *   { "apk": "bawthub-release.apk", "versionName": "0.1.0", "versionCode": 1, "builtAt": "…",
 *     "packageName": "com.bawthub.app", "certSha256": ["AB:CD:…"] }
 *
 *   BAWTHUB_ANDROID_APK_DIR  directory holding app.json and the APK, as the
 *     server sees it. Unset: no phone app is offered.
 *
 * The download routes sit behind the normal API identity checks. The Digital
 * Asset Links file is public (Chrome checks it before handing the sign-in
 * redirect to the app; see shellHandoff.ts) and names only the published app.
 */

import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { Hono } from "hono";

export interface ShellAppBuild {
  apk: string;
  versionName: string;
  versionCode: number;
  builtAt: string | null;
  size: number;
  packageName: string;
  certSha256: string[];
}

export async function readShellAppBuild(dir: string | undefined): Promise<ShellAppBuild | null> {
  if (!dir?.trim()) return null;
  try {
    const meta = JSON.parse(await readFile(path.join(dir, "app.json"), "utf8")) as Record<string, unknown>;
    const apk = typeof meta.apk === "string" ? meta.apk : "";
    // Only a plain file name inside the directory.
    if (!/^[A-Za-z0-9._-]+\.apk$/.test(apk)) return null;
    const info = await stat(path.join(dir, apk));
    if (!info.isFile()) return null;
    return {
      apk,
      versionName: String(meta.versionName ?? ""),
      versionCode: Number(meta.versionCode ?? 0) || 0,
      builtAt: typeof meta.builtAt === "string" ? meta.builtAt : null,
      size: info.size,
      packageName: typeof meta.packageName === "string" && /^[A-Za-z0-9_.]+$/.test(meta.packageName) ? meta.packageName : "",
      certSha256: Array.isArray(meta.certSha256)
        ? meta.certSha256.filter((f): f is string => typeof f === "string" && /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f))
        : [],
    };
  } catch {
    return null;
  }
}

export function createShellAppRoutes(env: NodeJS.ProcessEnv = process.env) {
  const routes = new Hono();
  const dir = () => env.BAWTHUB_ANDROID_APK_DIR;

  routes.get("/api/shell/app", async (c) => {
    c.header("Cache-Control", "no-store");
    const build = await readShellAppBuild(dir());
    if (!build) return c.json({ available: false });
    const { versionName, versionCode, builtAt, size } = build;
    return c.json({ available: true, versionName, versionCode, builtAt, size });
  });

  routes.get("/api/shell/app/download", async (c) => {
    const build = await readShellAppBuild(dir());
    if (!build) return c.json({ error: "No phone app is available on this server." }, 404);
    const file = path.join(dir() as string, build.apk);
    const name = `BawtHub-${build.versionName || build.versionCode}.apk`.replace(/[^A-Za-z0-9._-]/g, "_");
    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, {
      headers: {
        "Content-Type": "application/vnd.android.package-archive",
        "Content-Length": String(build.size),
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  return routes;
}

/** `/.well-known/assetlinks.json` for the published app; 404 when there is none. */
export function createAssetLinksRoutes(env: NodeJS.ProcessEnv = process.env) {
  const routes = new Hono();
  routes.get("/.well-known/assetlinks.json", async (c) => {
    const build = await readShellAppBuild(env.BAWTHUB_ANDROID_APK_DIR);
    if (!build?.packageName || build.certSha256.length === 0) return c.json([], 404);
    c.header("Cache-Control", "public, max-age=300");
    return c.json([{
      // handle_all_urls: browser sign-in returns to the app. get_login_creds: the
      // app's WebView may use this site's passkeys (WebAuthn in app mode).
      relation: ["delegate_permission/common.handle_all_urls", "delegate_permission/common.get_login_creds"],
      target: { namespace: "android_app", package_name: build.packageName, sha256_cert_fingerprints: build.certSha256 },
    }]);
  });
  return routes;
}
