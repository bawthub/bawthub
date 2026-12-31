/**
 * TASK-2951: download the BawtHub phone app (Android APK) from Settings.
 *
 * The APK is built per install (it carries the server address) by
 * mobile/build/build-apk.sh, which writes `app.json` next to the APK:
 *   { "apk": "bawthub-release.apk", "versionName": "0.1.0", "versionCode": 1, "builtAt": "…",
 *     "packageName": "com.bawthub.app", "certSha256": ["AB:CD:…"] }
 *
 *   BAWTHUB_ANDROID_APK_DIR  directory holding app.json and the APK, as the
 *     server sees it. Unset: the published general app is offered (below).
 *
 * The download routes sit behind the normal API identity checks. The Digital
 * Asset Links file is public (Chrome checks it before handing the sign-in
 * redirect to the app; see shellHandoff.ts) and names only the published app.
 */

import { Hono } from "hono";
import { requestUser } from "../lib/identity/requestUser";
import { prisma } from "../lib/prisma";
import { createShellAppSource } from "../lib/shellAppBuild";

/** Whether this person has a live sign-in made on a phone, in its browser or the app. */
async function signedInOnPhone(entityId: string): Promise<boolean> {
  const session = await prisma.authSession.findFirst({
    where: {
      user: { entityId },
      expiresAt: { gt: new Date() },
      OR: [{ userAgent: { contains: "iPhone" } }, { userAgent: { contains: "Android" } }],
    },
    select: { id: true },
  });
  return !!session;
}

export function createShellAppRoutes(
  env: NodeJS.ProcessEnv = process.env,
  source = createShellAppSource(env),
  phoneCheck: (entityId: string) => Promise<boolean> = signedInOnPhone,
) {
  const routes = new Hono();

  routes.get("/api/shell/app", async (c) => {
    c.header("Cache-Control", "no-store");
    const user = requestUser(c);
    const [build, phoneSignedIn] = await Promise.all([
      source.build(),
      // Only decides which setup view opens first; the download never depends on it.
      user ? phoneCheck(user).catch(() => false) : false,
    ]);
    if (!build) return c.json({ available: false, phoneSignedIn });
    const { versionName, versionCode, builtAt, size, certSha256 } = build;
    // certSha256: the updater only offers a build signed like the installed app.
    return c.json({ available: true, versionName, versionCode, builtAt, size, certSha256, phoneSignedIn });
  });

  routes.get("/api/shell/app/download", async (c) => {
    const file = await source.open();
    if (!file) return c.json({ error: "No phone app is available on this server." }, 404);
    const { build } = file;
    const name = `BawtHub-${build.versionName || build.versionCode}.apk`.replace(/[^A-Za-z0-9._-]/g, "_");
    return new Response(file.body, {
      headers: {
        "Content-Type": "application/vnd.android.package-archive",
        ...(file.size ? { "Content-Length": String(file.size) } : {}),
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });

  return routes;
}

/** `/.well-known/assetlinks.json` for the published app; 404 when there is none. */
export function createAssetLinksRoutes(env: NodeJS.ProcessEnv = process.env, source = createShellAppSource(env)) {
  const routes = new Hono();
  routes.get("/.well-known/assetlinks.json", async (c) => {
    const build = await source.build();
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
