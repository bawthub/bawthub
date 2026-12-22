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
    const parsed = parseShellAppMeta(meta, 1);
    if (!parsed) return null;
    const info = await stat(path.join(dir, parsed.apk));
    if (!info.isFile()) return null;
    return { ...parsed, size: info.size };
  } catch {
    return null;
  }
}

/**
 * TASK-3057: with no local build, the server offers the published general app
 * (it asks for the server address on first launch). Its app.json and APK sit
 * at BAWTHUB_ANDROID_APP_URL (default: the newest public `android-app…`
 * release); "off" offers nothing. app.json is fetched on demand and kept 10 minutes.
 */
export const PUBLISHED_ANDROID_TAGS_API = "https://api.github.com/repos/bawthub/bawthub/git/matching-refs/tags/android-app";
export const PUBLISHED_ANDROID_RELEASE_DOWNLOADS = "https://github.com/bawthub/bawthub/releases/download";
const PUBLISHED_TTL_MS = 10 * 60_000;

type FetchLike = (url: string) => Promise<Response>;

export function parseShellAppMeta(meta: Record<string, unknown>, size: number | null): ShellAppBuild | null {
  const apk = typeof meta.apk === "string" ? meta.apk : "";
  // Only a plain file name inside the directory.
  if (!/^[A-Za-z0-9._-]+\.apk$/.test(apk)) return null;
  const bytes = size ?? Number(meta.size ?? 0);
  return {
    apk,
    versionName: String(meta.versionName ?? ""),
    versionCode: Number(meta.versionCode ?? 0) || 0,
    builtAt: typeof meta.builtAt === "string" ? meta.builtAt : null,
    size: Number.isFinite(bytes) && bytes > 0 ? bytes : 0,
    packageName: typeof meta.packageName === "string" && /^[A-Za-z0-9_.]+$/.test(meta.packageName) ? meta.packageName : "",
    certSha256: Array.isArray(meta.certSha256)
      ? meta.certSha256.filter((f): f is string => typeof f === "string" && /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f))
      : [],
  };
}

/** The phone app this server offers: its own build, else the published one. */
export function createShellAppSource(env: NodeJS.ProcessEnv = process.env, fetcher: FetchLike = (u) => fetch(u)) {
  const configured = env.BAWTHUB_ANDROID_APP_URL?.trim() ?? "";
  // Releases are immutable, so each app version is its own `android-app-…`
  // release; the default source is the newest one.
  async function resolveBase(): Promise<string | null> {
    if (configured === "off") return null;
    if (configured) return configured.replace(/\/+$/, "");
    // Every android-app tag in one unpaginated list, however many other releases
    // exist; drafts have no tag yet. Highest version wins (bare tag = oldest).
    const res = await fetcher(PUBLISHED_ANDROID_TAGS_API);
    if (!res.ok) return null;
    const refs = (await res.json()) as { ref?: unknown }[];
    const version = (tag: string) => (tag.match(/^android-app-(\d+(?:\.\d+)*)$/)?.[1] ?? "").split(".").filter(Boolean).map(Number);
    const newer = (a: number[], b: number[]) => {
      for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
      return false;
    };
    let best: string | null = null;
    for (const r of Array.isArray(refs) ? refs : []) {
      const tag = typeof r.ref === "string" ? r.ref.replace(/^refs\/tags\//, "") : "";
      if (!/^android-app(-\d+(\.\d+)*)?$/.test(tag)) continue;
      if (best === null || newer(version(tag), version(best))) best = tag;
    }
    return best ? `${PUBLISHED_ANDROID_RELEASE_DOWNLOADS}/${best}` : null;
  }
  let cached: { at: number; base: string | null; build: ShellAppBuild | null } | null = null;
  async function published(): Promise<{ base: string; build: ShellAppBuild } | null> {
    if (configured === "off") return null;
    if (!cached || Date.now() - cached.at > PUBLISHED_TTL_MS) {
      let base: string | null = null;
      let build: ShellAppBuild | null = null;
      try {
        base = await resolveBase();
        const res = base ? await fetcher(`${base}/app.json`) : null;
        if (res?.ok) build = parseShellAppMeta((await res.json()) as Record<string, unknown>, null);
      } catch {
        build = null;
      }
      cached = { at: Date.now(), base, build };
    }
    return cached.base && cached.build ? { base: cached.base, build: cached.build } : null;
  }
  return {
    async build(): Promise<ShellAppBuild | null> {
      return (await readShellAppBuild(env.BAWTHUB_ANDROID_APK_DIR)) ?? (await published())?.build ?? null;
    },
    /** The APK bytes, or null when none is offered or the published file can't be fetched. */
    async open(): Promise<{ build: ShellAppBuild; body: ReadableStream; size: number | null } | null> {
      const dir = env.BAWTHUB_ANDROID_APK_DIR;
      const local = await readShellAppBuild(dir);
      if (local) {
        return { build: local, body: Readable.toWeb(createReadStream(path.join(dir as string, local.apk))) as ReadableStream, size: local.size };
      }
      const remote = await published();
      if (!remote) return null;
      const res = await fetcher(`${remote.base}/${remote.build.apk}`).catch(() => null);
      if (!res?.ok || !res.body) return null;
      const length = Number(res.headers.get("content-length"));
      return { build: remote.build, body: res.body, size: Number.isFinite(length) && length > 0 ? length : null };
    },
  };
}

export function createShellAppRoutes(env: NodeJS.ProcessEnv = process.env, source = createShellAppSource(env)) {
  const routes = new Hono();

  routes.get("/api/shell/app", async (c) => {
    c.header("Cache-Control", "no-store");
    const build = await source.build();
    if (!build) return c.json({ available: false });
    const { versionName, versionCode, builtAt, size, certSha256 } = build;
    // certSha256: the updater only offers a build signed like the installed app.
    return c.json({ available: true, versionName, versionCode, builtAt, size, certSha256 });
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

/**
 * The origins Android reports for a passkey used inside the app: the APK's
 * signing certificate, never the site's address.
 */
export function androidPasskeyOrigins(build: ShellAppBuild | null): string[] {
  return (build?.certSha256 ?? []).map((cert) => `android:apk-key-hash:${Buffer.from(cert.replaceAll(":", ""), "hex").toString("base64url")}`);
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
