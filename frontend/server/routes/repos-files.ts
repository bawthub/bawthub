import fs from "node:fs/promises";
import path from "node:path";
import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import { realPathInside, resolveRootPath } from "../lib/repoFileBoundary";
import { fileCheck, refuseFile } from "../lib/repoFileAccess";
import { MAX_FILE_BYTES, readWorktreeFile } from "../lib/readRepoFile";

export const DIRECTORY_PAGE_SIZE = 500;
const MAX_DIRECTORY_OFFSET = 100_000;

/** Filesystem browsing is independent of Git status and repository registration. */
async function fileResponse(c: Context<AppEnv>, root: string, relative: string) {
  if (!relative || !resolveRootPath(root, relative)) return c.json({ error: "Invalid mounted file path" }, 400);
  const result = await readWorktreeFile(root, relative, fileCheck(c));
  if (result.kind === "refused") return refuseFile(c);
  if (result.kind === "missing") return c.json({ error: "File no longer exists" }, 404);
  return c.json({ ...result, path: relative, source: "Current filesystem", byteLimit: MAX_FILE_BYTES });
}

export function createRepoFileRoutes(
  root: string,
  /** `root` when the repository lives in another folder than the mounted one. */
  resolveRepo?: (id: string) => Promise<{ abs: string; root?: string } | null>,
) {
  const routes = new Hono<AppEnv>();
  routes.use("/api/repos/files/*", async (c, next) => { c.header("Cache-Control", "no-store"); await next(); });
  routes.get("/api/repos/files/tree", async (c) => {
    const relative = c.req.query("path") ?? "";
    const candidate = resolveRootPath(root, relative);
    const offset = Number(c.req.query("offset") ?? 0);
    if (!candidate || !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_DIRECTORY_OFFSET) {
      return c.json({ error: "Invalid mounted directory path or page" }, 400);
    }
    const real = await realPathInside(root, candidate);
    if (!real) return c.json({ error: "Directory unavailable inside the mounted root" }, 404);
    try {
      if ((await fs.lstat(candidate)).isSymbolicLink()) return c.json({ error: "Symlinks cannot be expanded" }, 400);
      const directory = await fs.opendir(real);
      const entries: Array<{ name: string; path: string; kind: string }> = [];
      let scanned = 0;
      let more = false;
      try {
        while (true) {
          const entry = await directory.read();
          if (!entry) break;
          if (scanned++ < offset) continue;
          if (entries.length === DIRECTORY_PAGE_SIZE) { more = true; break; }
          entries.push({
            name: entry.name,
            path: path.posix.join(relative, entry.name),
            kind: entry.isSymbolicLink() ? "symlink" : entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other",
          });
        }
      } finally { await directory.close(); }
      entries.sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name));
      const next = offset + entries.length;
      return c.json({
        path: relative, entries, limit: DIRECTORY_PAGE_SIZE, truncated: more,
        nextOffset: more && next <= MAX_DIRECTORY_OFFSET ? next : null,
        limitReached: more && next > MAX_DIRECTORY_OFFSET,
      });
    } catch {
      return c.json({ error: "Directory is unreadable or no longer available" }, 404);
    }
  });
  routes.get("/api/repos/files/content", async (c) => {
    const relative = c.req.query("path") ?? "";
    return fileResponse(c, await fs.realpath(root).catch(() => root), relative);
  });
  routes.get("/api/repos/:id/file", async (c) => {
    c.header("Cache-Control", "no-store");
    const repo = await resolveRepo?.(c.req.param("id"));
    const inside = repo && await realPathInside(repo.root ?? root, repo.abs);
    if (!inside) return c.json({ error: "Repository unavailable inside the mounted root" }, 404);
    return fileResponse(c, inside, c.req.query("file") ?? "");
  });
  return routes;
}
