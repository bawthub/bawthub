import { defineConfig, type Plugin, type ViteDevServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import type { IncomingMessage, ServerResponse } from "node:http";
import { appCspHeaders, cspMode } from "./server/lib/contentSecurity";

// Unique per deploy. `make rebuild-prod` sets SOURCE_VERSION=<sha>-<epoch> and
// the Dockerfile builder stage declares it as an ARG before `pnpm run build`,
// so it's readable here. Falls back to "dev" for local/HMR builds, which turns
// the client-side version gate OFF (nothing to compare against).
const BUILD_ID = process.env.SOURCE_VERSION || "dev";

// Emit /version.json into the build so a running (possibly stale) client can
// poll the deployed build id and self-reload, and put the same id in index.html
// for the page to know its own (src/lib/buildId.ts). Never `define` it into the
// bundle: that renames nearly every file on every release. Both are served
// uncached by the Hono server.
function buildIdentity(): Plugin {
  return {
    name: "build-identity",
    apply: "build",
    transformIndexHtml: () => [
      { tag: "meta", attrs: { name: "build-id", content: BUILD_ID }, injectTo: "head" },
    ],
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: JSON.stringify({ buildId: BUILD_ID }),
      });
    },
  };
}

/** Text-like build output worth compressing; source maps are left alone. */
const PRECOMPRESS = /\.(?:js|mjs|css|html|json|svg|wasm|txt)$/;

/**
 * Write .br and .gz beside each text file, which the server sends instead of
 * compressing the same bytes on every visit (`precompressed` in server/app.ts).
 */
export async function precompressDir(dir: string): Promise<void> {
  const files = fs.readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => path.join(dir, name))
    .filter((file) => PRECOMPRESS.test(file) && fs.statSync(file).isFile() && fs.statSync(file).size >= 1024);
  // One at a time per format keeps a build from taking every core.
  for (const file of files) {
    const body = await fs.promises.readFile(file);
    const [br, gz] = await Promise.all([promisify(zlib.brotliCompress)(body), promisify(zlib.gzip)(body, { level: 9 })]);
    await Promise.all([fs.promises.writeFile(`${file}.br`, br), fs.promises.writeFile(`${file}.gz`, gz)]);
  }
}

function precompress(): Plugin {
  let outDir = "";
  return {
    name: "precompress",
    apply: "build",
    configResolved(config) { outDir = path.resolve(config.root, config.build.outDir); },
    // Last, so index.html and the copied public files are there.
    closeBundle: { order: "post", sequential: true, handler: () => precompressDir(outDir) },
  };
}

export function denyInternalDevPaths(server: ViteDevServer): void {
  server.middlewares.use((req, res, next) => {
    const pathname = new URL(req.url ?? "/", "http://vite.invalid").pathname;
    // TASK-3583: purchased motion is only ever served by the owner-checked API route.
    const lower = pathname.toLowerCase();
    if (pathname === "/internal" || pathname.startsWith("/internal/")
        || (!lower.startsWith("/api/") && (lower.includes("/private-idles") || lower.includes("%2fprivate-idles")))) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "Not found" }));
      return;
    }
    next();
  });
}

// Dev-only preview of the public marketing site at /site-preview/. It is served
// from the sibling repo by middleware rather than living under public/, so a
// production build never copies (or trips over) it. SITE_PREVIEW_DIR overrides
// the default /repos mount used by the dev container.
const SITE_PREVIEW_PREFIX = "/site-preview";
const SITE_PREVIEW_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".woff2": "font/woff2",
};

export function serveSitePreview(server: ViteDevServer, root: string): void {
  const base = path.resolve(root);
  server.middlewares.use((req, res, next) => {
    const pathname = decodeURIComponent(
      new URL(req.url ?? "/", "http://vite.invalid").pathname,
    );
    if (pathname !== SITE_PREVIEW_PREFIX && !pathname.startsWith(`${SITE_PREVIEW_PREFIX}/`)) {
      next();
      return;
    }
    if (pathname === SITE_PREVIEW_PREFIX) {
      res.statusCode = 301;
      res.setHeader("Location", `${SITE_PREVIEW_PREFIX}/`);
      res.end();
      return;
    }
    let file = path.resolve(base, `.${pathname.slice(SITE_PREVIEW_PREFIX.length)}`);
    if (file !== base && !file.startsWith(`${base}${path.sep}`)) {
      res.statusCode = 404;
      res.end();
      return;
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end(`site preview not found under ${base}`);
      return;
    }
    res.setHeader(
      "Content-Type",
      SITE_PREVIEW_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    );
    res.setHeader("Cache-Control", "no-store");
    // The file can vanish (or turn unreadable) between stat and the async open;
    // an unhandled stream error would take down the whole dev server.
    const stream = fs.createReadStream(file);
    stream.on("error", () => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.statusCode = 404;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.end("site preview file could not be read");
    });
    stream.pipe(res);
  });
}

function sitePreview(): Plugin {
  return {
    name: "dev-site-preview",
    apply: "serve",
    configureServer: (server) =>
      serveSitePreview(server, process.env.SITE_PREVIEW_DIR || "/repos/bawthub-public-site"),
  };
}

type ProxyResEmitter = {
  on(
    event: "proxyRes",
    listener: (
      proxyRes: IncomingMessage,
      req: IncomingMessage,
      res: ServerResponse,
    ) => void,
  ): unknown;
};

// Vite's proxy forwards upstream bodies with a bare `proxyRes.pipe(res)`. If
// the upstream socket dies mid-body (Hono torn down by an llm-bawt restart),
// the source stream closes WITHOUT emitting `end`, and `pipe` never closes the
// destination — the browser's long-lived SSE stays OPEN and silent forever, so
// EventSource never fires `onerror` and never reconnects. Propagate an
// incomplete upstream close to the client socket instead.
export function propagateUpstreamAbort(proxy: ProxyResEmitter): void {
  proxy.on("proxyRes", (proxyRes, _req, res) => {
    proxyRes.once("close", () => {
      if (!proxyRes.complete && !res.writableEnded && !res.destroyed) {
        res.destroy();
      }
    });
  });
}

function denyInternalPaths(): Plugin {
  return {
    name: "deny-internal-public-paths",
    apply: "serve",
    enforce: "pre",
    configureServer: denyInternalDevPaths,
  };
}

export function appDocumentSecurity(server: ViteDevServer): void {
  const headers = appCspHeaders(cspMode());
  server.middlewares.use((req, res, next) => {
    const pathname = new URL(req.url ?? "/", "http://vite.invalid").pathname;
    // API/file policies belong to Hono; the separate marketing preview is not
    // an app document. No client hooks, prompts or image-loading changes.
    if (!pathname.startsWith("/api/") && pathname !== "/api"
      && pathname !== SITE_PREVIEW_PREFIX && !pathname.startsWith(`${SITE_PREVIEW_PREFIX}/`)) {
      for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    }
    next();
  });
}

export default defineConfig({
  plugins: [
    denyInternalPaths(),
    { name: "app-document-security", apply: "serve", configureServer: appDocumentSecurity },
    sitePreview(), react(), tailwindcss(), buildIdentity(), precompress(),
  ],

  resolve: {
    alias: [
      // Prisma stub — prevents @prisma/client from leaking into client bundle
      { find: "@/lib/prisma", replacement: path.resolve(__dirname, "./src/compat/prisma-stub.ts") },
      // General path alias — MUST be last
      { find: "@", replacement: path.resolve(__dirname, "./src") },
    ],
  },

  // Disable the repo-root postcss.config.mjs — Tailwind 4 is handled by the
  // @tailwindcss/vite plugin above, not PostCSS.
  css: {
    postcss: { plugins: [] },
  },

  server: {
    port: 5173,
    // Vite's built-in CORS middleware answers OPTIONS before configureServer
    // plugins. Disable it so denyInternalPaths owns every /internal method;
    // public /api CORS remains Hono's responsibility behind the Vite proxy.
    cors: false,
    // storage/ holds upload blobs (STORAGE_BACKEND=fs), never source code.
    // Keep the watcher out: blob writes would churn HMR, and a stale handle
    // there once crashed chokidar and took the whole dev server down.
    // Function matcher (not glob) so it works regardless of chokidar version.
    watch: {
      ignored: (watchedPath: string) => {
        const storageDir = path.resolve(__dirname, "storage");
        return watchedPath === storageDir || watchedPath.startsWith(storageDir + "/");
      },
    },
    // Proxy API requests to Hono dev server during development
    proxy: {
      // ws: calls (/api/v1/*) and live streams on plain HTTP arrive as WebSockets;
      // Hono's sign-in gate sees them all (TASK-2235, TASK-4022).
      "/api": {
        target: "http://localhost:3001",
        // Preserve the real Host; forwarded metadata needs explicit proxy trust.
        changeOrigin: false,
        ws: true,
        // Append this hop's real client to X-Forwarded-For so Hono sees who
        // reached Vite, not just loopback (TASK-1653 subject source gate).
        xfwd: true,
        configure: propagateUpstreamAbort,
      },
      // Signed announcement audio, fetched by home speakers (TASK-3818).
      "/v1/uploads/": { target: "http://localhost:3001", changeOrigin: false, xfwd: true },
    },
    // Allow all hosts — Traefik forwards various hostnames and Docker
    // internal IPs. Listing them all is fragile; true disables the check
    // because this dev server is behind Traefik (not exposed directly).
    allowedHosts: true,
  },

  build: {
    outDir: "dist/client",
    // Generate source maps for debugging
    sourcemap: true,
  },

  // Exclude server-only Node.js packages from dep optimization.
  // Without this, Vite pre-bundles them into browser-served JS and
  // they crash on missing Buffer/events/fs.
  optimizeDeps: {
    // Only the lazy mockup tags use it (TASK-3876). Found late, it would make
    // dev reload the page the first time someone opens a tagged mockup.
    include: ["react-dom/server"],
    exclude: [
      "@prisma/client",
      "@prisma/adapter-pg",
      "pg",
      "sharp",
    ],
  },

  // Expose env vars prefixed with VITE_ to client code
  envPrefix: "VITE_",
});
