import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";

/**
 * TASK-3583: idle motion installed privately for this installation. Files live
 * at <privateIdlesRoot>/<model>.json, outside every web root and out of
 * GitHub. Access is the app's normal access; no extra account check (operator
 * decision). Subfolders are never served.
 */
export const PRIVATE_IDLE_MAX_BYTES = 12 * 1024 * 1024;
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,127}$/;
const PRIVATE_HEADERS = { "Cache-Control": "private, no-store", Vary: "Cookie, Authorization" };

/**
 * Never inside a web root. With no AVATAR_ASSETS_DIR the assets folder is the
 * source tree's public/, and the whole frontend folder is Vite's dev root, so
 * the fallback is in the service user's home instead.
 */
export function privateIdlesRoot(env = process.env, home = os.homedir()): string {
  const explicit = env.PRIVATE_IDLES_DIR?.trim();
  if (explicit) return explicit;
  const assets = env.AVATAR_ASSETS_DIR?.trim();
  return assets ? path.join(assets, "private-idles") : path.join(home, ".bawthub", "private-idles");
}

/** The file for a model, or null if the name could name anything else. */
export function resolvePrivateIdle(model: string, root = privateIdlesRoot()): string | null {
  if (!MODEL_NAME.test(model) || model.includes("..")) return null;
  return path.join(root, `${model}.json`);
}

export function createPrivateIdleRoutes(root: () => string = () => privateIdlesRoot()) {
  const app = new Hono();
  app.get("/api/avatar/private-idles/:model", (c) => {
    const notFound = () => c.json({ error: "not_found" }, 404, PRIVATE_HEADERS);
    const file = resolvePrivateIdle(c.req.param("model"), root());
    if (!file) return notFound();
    let real: string;
    let size: number;
    try {
      // No symlinked file, and the real file must be the root's direct child.
      if (fs.lstatSync(file).isSymbolicLink()) return notFound();
      real = fs.realpathSync(file);
      if (path.dirname(real) !== fs.realpathSync(root())) return notFound();
      const stat = fs.statSync(real);
      if (!stat.isFile()) return notFound();
      size = stat.size;
    } catch {
      return notFound();
    }
    if (size > PRIVATE_IDLE_MAX_BYTES) return c.json({ error: "too_large" }, 413, PRIVATE_HEADERS);
    const body = fs.readFileSync(real);
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "application/json", "Content-Length": String(body.length), ...PRIVATE_HEADERS },
    });
  });
  return app;
}

export const privateIdleRoutes = createPrivateIdleRoutes();
