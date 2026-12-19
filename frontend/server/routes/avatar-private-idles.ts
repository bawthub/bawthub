import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono, type Context } from "hono";
import { requestUserIsAdmin, verifiedUser } from "../lib/identity/requestUser";
import { serviceCaller } from "../lib/identity/serviceCaller";
import { isWellFormedUserId } from "../lib/identity/userDirectory";

/**
 * TASK-3583: idle motion a person bought and installed privately. A licence
 * belongs to one person, so the files are kept per verified user:
 * <privateIdlesRoot>/<userId>/<model>.json. A request reads only its own
 * user's folder; there is no shared fallback. Nothing is cached outside the
 * requester's browser.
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

/**
 * The verified person this request may read for: proved by a session or the
 * trusted identity proxy (never a picker selection), with operator authority,
 * never a bot. Null means refuse.
 */
export function privateIdleReader(c: Context): string | null {
  if (serviceCaller(c)) return null;
  const user = verifiedUser(c);
  if (!user || !requestUserIsAdmin(c) || !isWellFormedUserId(user.id)) return null;
  return user.id;
}

/** The file for a user's model, or null if either name could name anything else. */
export function resolvePrivateIdle(userId: string, model: string, root = privateIdlesRoot()): string | null {
  if (!isWellFormedUserId(userId) || !MODEL_NAME.test(model) || model.includes("..")) return null;
  return path.join(root, userId, `${model}.json`);
}

export function createPrivateIdleRoutes(root: () => string = () => privateIdlesRoot()) {
  const app = new Hono();
  app.get("/api/avatar/private-idles/:model", (c) => {
    const reader = privateIdleReader(c);
    if (!reader) return c.json({ error: "owner_only" }, 403, PRIVATE_HEADERS);
    const notFound = () => c.json({ error: "not_found" }, 404, PRIVATE_HEADERS);
    const file = resolvePrivateIdle(reader, c.req.param("model"), root());
    if (!file) return notFound();
    let real: string;
    let size: number;
    try {
      // No symlinks anywhere: the user folder and the file must both be real
      // and the file the folder's direct child.
      const userDir = path.dirname(file);
      if (fs.lstatSync(userDir).isSymbolicLink() || fs.lstatSync(file).isSymbolicLink()) return notFound();
      real = fs.realpathSync(file);
      if (path.dirname(real) !== path.join(fs.realpathSync(root()), reader)) return notFound();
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
