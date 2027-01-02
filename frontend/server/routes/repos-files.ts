import fs from "node:fs/promises";
import path from "node:path";
import { Hono, type Context } from "hono";
import type { AppEnv } from "../lib/env";
import { realPathInside, resolveRootPath } from "../lib/repoFileBoundary";
import { fileCheck, listCheckoutFiles, refuseFile } from "../lib/repoFileAccess";
import { MAX_FILE_BYTES, readWorktreeFile } from "../lib/readRepoFile";

export const DIRECTORY_PAGE_SIZE = 500;
const MAX_DIRECTORY_OFFSET = 100_000;
export const SEARCH_LIMIT = 500;

/** Filesystem browsing is independent of Git status and repository registration. */
async function fileResponse(c: Context<AppEnv>, root: string, relative: string) {
  if (!relative || !resolveRootPath(root, relative)) return c.json({ error: "Invalid mounted file path" }, 400);
  const result = await readWorktreeFile(root, relative, fileCheck(c));
  if (result.kind === "refused") return refuseFile(c);
  if (result.kind === "missing") return c.json({ error: "File no longer exists" }, 404);
  return c.json({ ...result, path: relative, source: "Current filesystem", byteLimit: MAX_FILE_BYTES });
}

/** One page of a folder inside `root`: its whole listing in order, folders first. */
async function directoryResponse(c: Context<AppEnv>, root: string, relative: string) {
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
    const all: Array<{ name: string; path: string; kind: string }> = [];
    let limitReached = false;
    try {
      for (let entry = await directory.read(); entry; entry = await directory.read()) {
        if (all.length === MAX_DIRECTORY_OFFSET) { limitReached = true; break; }
        all.push({
          name: entry.name,
          path: path.posix.join(relative, entry.name),
          kind: entry.isSymbolicLink() ? "symlink" : entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other",
        });
      }
    } finally { await directory.close(); }
    all.sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name));
    const next = offset + DIRECTORY_PAGE_SIZE;
    const more = next < all.length;
    return c.json({
      path: relative, entries: all.slice(offset, next), limit: DIRECTORY_PAGE_SIZE, truncated: more || limitReached,
      nextOffset: more ? next : null, remaining: Math.max(0, all.length - next),
      limitReached: limitReached && !more,
    });
  } catch {
    return c.json({ error: "Directory is unreadable or no longer available" }, 404);
  }
}

/** Files in a repository whose path contains the text. Git's list: tracked and new files, not ignored ones. */
async function searchResponse(c: Context<AppEnv>, repo: string) {
  const needle = (c.req.query("q") ?? "").trim().toLowerCase();
  if (!needle) return c.json({ error: "Nothing to search for" }, 400);
  try {
    const files = await listCheckoutFiles(repo);
    const matches = files.filter((file) => file.toLowerCase().includes(needle)).sort((a, b) => a.localeCompare(b));
    return c.json({ paths: matches.slice(0, SEARCH_LIMIT), total: matches.length });
  } catch {
    return c.json({ error: "This repository's files can't be searched right now" }, 503);
  }
}

export function createRepoFileRoutes(
  root: string,
  /** `root` when the repository lives in another folder than the mounted one. */
  resolveRepo?: (id: string) => Promise<{ abs: string; root?: string } | null>,
) {
  const routes = new Hono<AppEnv>();
  /** Answers from inside one repository's folder, never outside it. */
  const inRepo = async (c: Context<AppEnv>, answer: (folder: string) => Promise<Response>) => {
    c.header("Cache-Control", "no-store");
    const repo = await resolveRepo?.(c.req.param("id") ?? "");
    const inside = repo && await realPathInside(repo.root ?? root, repo.abs);
    return inside ? answer(inside) : c.json({ error: "Repository unavailable inside the mounted root" }, 404);
  };
  routes.use("/api/repos/files/*", async (c, next) => { c.header("Cache-Control", "no-store"); await next(); });
  routes.get("/api/repos/files/tree", (c) => directoryResponse(c, root, c.req.query("path") ?? ""));
  routes.get("/api/repos/files/content", async (c) => {
    const relative = c.req.query("path") ?? "";
    return fileResponse(c, await fs.realpath(root).catch(() => root), relative);
  });
  routes.get("/api/repos/:id/file", (c) => inRepo(c, (folder) => fileResponse(c, folder, c.req.query("file") ?? "")));
  routes.get("/api/repos/:id/files/tree", (c) => inRepo(c, (folder) => directoryResponse(c, folder, c.req.query("path") ?? "")));
  routes.get("/api/repos/:id/files/search", (c) => inRepo(c, (folder) => searchResponse(c, folder)));
  return routes;
}
