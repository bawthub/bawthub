/**
 * Git working-tree viewer routes (TASK-634) — /api/repos.
 *
 * Read-only git status/diff over tracked repos bind-mounted at /repos:ro in
 * the frontend container. Git runs only through lib/git.ts, paths after `--`,
 * 1 MB read cap per side.
 *
 *   GET    /api/repos                  tracked repos + live summary
 *   GET    /api/repos/tracked          tracked { id, name } only, no Git scan
 *   GET    /api/repos/browse?path=     browse directories safely under /repos
 *   POST   /api/repos                  add { name, path } (path relative to /repos)
 *   POST   /api/repos/clone            app-owned clone { url, name?, branch? } + track
 *   DELETE /api/repos/:id              stop tracking
 *   GET    /api/repos/:id/status       staged/unstaged/untracked files + numstat
 *   GET    /api/repos/:id/diff?file=&staged=  { oldText, newText, binary, truncated }
 */

import path from "node:path";
import fs from "node:fs/promises";
import { Hono } from "hono";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import type { AppEnv } from "../lib/env";
import { cloneWorkspace, WorkspaceCloneError } from "../lib/workspaceClone";
import { isRecord } from "../lib/systemRoutes";
import { fileCheck, refuseFile } from "../lib/repoFileAccess";
import { realPathInside } from "../lib/repoFileBoundary";
import { createRepoFileRoutes } from "./repos-files";
import { botFolderOf, loadRepoDiff, loadRepoStatus, repoAbsPath, REPOS_ROOT, RefusedRepoDiffError, resolveRepoPath, StaleRepoDiffError } from "../lib/repoGit";

export const repoRoutes = new Hono<AppEnv>();

repoRoutes.route("/", createRepoFileRoutes(REPOS_ROOT, async (id) => {
  const resolved = await repoAbsPath(id);
  const botFolder = resolved && botFolderOf(resolved.abs);
  if (botFolder) return { abs: resolved.abs, root: botFolder };
  // Linked worktrees may also have a host-path alias. Reads use only the
  // equivalent relative path in the existing REPOS_ROOT mount.
  const abs = resolved ? resolveRepoPath(resolved.repo.path) : null;
  return abs ? { abs } : null;
}));

// ── Routes ───────────────────────────────────────────────────────────

/** Tracked repos only, from the DB with no Git scan: the top bar's Repos menu (TASK-2186). */
repoRoutes.get("/api/repos/tracked", async (c) => {
  const repos = await prisma.trackedRepo.findMany({
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true },
  });
  return c.json({ repos });
});

repoRoutes.get("/api/repos/browse", async (c) => {
  const requested = c.req.query("path")?.trim() ?? "";
  const candidate = resolveRepoPath(requested);
  if (!candidate) {
    return c.json({ error: "path must resolve inside /repos" }, 400);
  }
  const abs = await realPathInside(REPOS_ROOT, candidate);
  if (!abs) {
    return c.json({ error: "directory not found inside /repos" }, 404);
  }

  let stat;
  try {
    stat = await fs.stat(abs);
  } catch {
    return c.json({ error: "directory not found inside /repos" }, 404);
  }
  if (!stat.isDirectory()) {
    return c.json({ error: "path is not a directory" }, 400);
  }

  let isGitRepo = false;
  try {
    const gitStat = await fs.stat(path.join(abs, ".git"));
    isGitRepo = gitStat.isDirectory() || gitStat.isFile();
  } catch {
    // Not every browsable directory is a repository.
  }

  const entries = [];
  for (const entry of await fs.readdir(abs, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const childCandidate = path.join(abs, entry.name);
    const childReal = await realPathInside(REPOS_ROOT, childCandidate);
    if (!childReal) continue;
    try {
      const childStat = await fs.stat(childReal);
      if (!childStat.isDirectory()) continue;
      let childIsGitRepo = false;
      try {
        const gitStat = await fs.stat(path.join(childReal, ".git"));
        childIsGitRepo = gitStat.isDirectory() || gitStat.isFile();
      } catch {
        // Regular directory.
      }
      entries.push({
        name: entry.name,
        path: path.relative(REPOS_ROOT, childReal),
        isGitRepo: childIsGitRepo,
      });
    } catch {
      // Skip unreadable or disappearing entries.
    }
  }
  entries.sort((a, b) => Number(b.isGitRepo) - Number(a.isGitRepo) || a.name.localeCompare(b.name));

  const normalizedPath = path.relative(REPOS_ROOT, abs);
  return c.json({
    path: normalizedPath,
    parentPath: normalizedPath ? path.dirname(normalizedPath) === "." ? "" : path.dirname(normalizedPath) : null,
    isGitRepo,
    entries,
  });
});

repoRoutes.post("/api/repos", async (c) => {
  let body: { name?: unknown; path?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid JSON body" }, 400);
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const rel = typeof body.path === "string" ? body.path.trim() : "";
  if (!name || !rel) {
    return c.json({ error: "name and path are required" }, 400);
  }
  const candidate = resolveRepoPath(rel);
  if (!candidate) {
    return c.json({ error: "path must resolve inside /repos" }, 400);
  }
  const abs = await realPathInside(REPOS_ROOT, candidate);
  if (!abs) {
    return c.json({ error: "path must resolve inside /repos" }, 400);
  }
  try {
    const stat = await fs.stat(path.join(abs, ".git"));
    if (!stat.isDirectory() && !stat.isFile()) {
      return c.json({ error: "path is not a git repository (no .git)" }, 400);
    }
  } catch {
    return c.json({ error: "path is not a git repository (no .git)" }, 400);
  }
  const normalizedRel = path.relative(REPOS_ROOT, abs) || rel;
  const existing = await prisma.trackedRepo.findUnique({
    where: { path: normalizedRel },
  });
  if (existing) {
    return c.json({ error: "repo already tracked", repo: existing }, 409);
  }
  const repo = await prisma.trackedRepo.create({
    data: { name, path: normalizedRel },
  });
  return c.json({ repo }, 201);
});

// The bridge classifies Git's failure into a fixed code; only these static
// texts reach the browser, never Git's own output.
const CLONE_FAILURES: Record<string, string> = Object.assign(Object.create(null), {
  clone_no_access: "The repository was not found, or this install's Git login can't read it. Check the URL and that the connected GitHub account has access.",
  clone_branch_not_found: "That branch doesn't exist in this repository. Check the branch name, or leave it empty for the default branch.",
  clone_network: "Couldn't reach the Git server. Check the network and try again.",
});

// Cloning is owned by the app/bridge. This process only reads the /repos mount.
repoRoutes.post("/api/repos/clone", async (c) => {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await c.req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    body = parsed as Record<string, unknown>;
  } catch {
    return c.json({ error: "Invalid clone request." }, 400);
  }
  const hasControlChars = (value: string) =>
    [...value].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);
  const url = typeof body.url === "string" ? body.url.trim() : "";
  // Never forward URL credentials, query strings or fragments (which can carry
  // tokens). The fixed SSH account "git" is a transport user, not a credential.
  let safeUrl = false;
  try {
    if (/^git@[a-zA-Z0-9.-]+:[a-zA-Z0-9._/-]+$/.test(url)) {
      safeUrl = true;
    } else {
      const parsed = new URL(url);
      safeUrl = (parsed.protocol === "https:" && !parsed.username && !parsed.password
        || parsed.protocol === "ssh:" && parsed.username === "git" && !parsed.password)
        && Boolean(parsed.hostname) && !parsed.search && !parsed.hash
        && !/[?#\\\s]/.test(url);
    }
  } catch {
    // All validation errors are static; never include the submitted URL.
  }
  if (!safeUrl || url.length > 2048 || hasControlChars(url) || url.includes(" ")) {
    return c.json({ error: "Use a repository HTTPS or Git SSH URL without credentials, query strings or fragments." }, 400);
  }
  for (const key of ["name", "branch"] as const) {
    if (body[key] !== undefined && (typeof body[key] !== "string"
      || (body[key] as string).length > 255 || hasControlChars(body[key] as string))) {
      return c.json({ error: "Folder name and branch must be plain text." }, 400);
    }
  }
  const input = {
    url,
    ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
    ...(typeof body.branch === "string" && body.branch.trim() ? { branch: body.branch.trim() } : {}),
  };
  let response: { status: number };
  let result: Record<string, unknown>;
  try {
    const reply = await cloneWorkspace(input);
    response = reply;
    result = isRecord(reply.body) ? reply.body : {};
  } catch (err) {
    if (err instanceof WorkspaceCloneError && err.code === "clone_bad_response") {
      return c.json({ error: "Clone completed but could not be tracked. Use Browse folders to find and add the repository; no files were removed." }, 502);
    }
    const timeout = err instanceof WorkspaceCloneError && err.code === "clone_timeout";
    return c.json({
      error: timeout
        ? "Clone timed out. Check Browse folders before retrying; the repository may still appear."
        : "Clone service is unavailable. Try again later.",
    }, timeout ? 504 : 503);
  }
  if (response.status < 200 || response.status >= 300) {
    // Do not relay the backend's message: Git errors can contain remote URLs/tokens.
    const code = isRecord(result.detail) ? result.detail.code : undefined;
    if (response.status === 400) return c.json({ error: "Invalid repository URL, folder name or branch." }, 400);
    if (response.status === 409) return c.json({ error: "That folder already exists. Use Browse folders to add an existing repository." }, 409);
    if (response.status === 503) {
      const disconnected = code === "github_not_connected";
      return c.json({
        error: disconnected ? "GitHub is not connected. Connect GitHub in Providers, then try again." : "Clone service is unavailable. Check the bridge and GitHub connection.",
        ...(disconnected ? { code: "github_not_connected" } : {}),
      }, 503);
    }
    if (response.status === 504) return c.json({ error: "Clone timed out. Check Browse folders before retrying." }, 504);
    const reason = typeof code === "string" ? CLONE_FAILURES[code] : undefined;
    // User-correctable failures are 4xx so the global 5xx "Server error" toast
    // stays quiet; the dialog shows the reason inline.
    const userStatus = code === "clone_no_access" ? 403
      : code === "clone_branch_not_found" ? 422 : 502;
    return c.json(reason
      ? { error: reason, code }
      : { error: "Git could not clone this repository. Check access, URL and branch." }, reason ? userStatus : 502);
  }
  const rel = result.path;
  const recovery = "Clone completed but could not be tracked. Use Browse folders to find and add the repository; no files were removed.";
  if (typeof result.name !== "string" || !result.name.trim()
    || result.name.length > 255 || hasControlChars(result.name)
    || (result.branch !== undefined && (typeof result.branch !== "string"
      || !result.branch.trim() || result.branch.length > 255 || hasControlChars(result.branch)))
    || typeof rel !== "string" || rel.length > 255 || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(rel)) {
    return c.json({ error: recovery }, 502);
  }
  const candidate = resolveRepoPath(rel);
  const abs = candidate ? await realPathInside(REPOS_ROOT, candidate) : null;
  const root = await fs.realpath(REPOS_ROOT).catch(() => null);
  if (!abs || !root || path.relative(root, abs) !== rel) return c.json({ error: recovery }, 502);
  try {
    const stat = await fs.stat(abs);
    const gitPath = path.join(abs, ".git");
    const gitStat = await fs.lstat(gitPath);
    if (!stat.isDirectory() || gitStat.isSymbolicLink() || (!gitStat.isDirectory() && !gitStat.isFile())) {
      return c.json({ error: recovery }, 502);
    }
  } catch {
    return c.json({ error: recovery }, 502);
  }
  try {
    // Atomic create-or-read: keep a row another request just tracked unchanged.
    const repo = await prisma.trackedRepo.upsert({
      where: { path: rel },
      create: { name: result.name.trim(), path: rel },
      update: {},
    });
    return c.json({ repo }, 201);
  } catch {
    // Prisma may emulate an empty-update upsert. A simultaneous insert can
    // still win its unique constraint; read that winner without renaming it.
    const repo = await prisma.trackedRepo.findUnique({ where: { path: rel } }).catch(() => null);
    if (repo) return c.json({ repo }, 201);
    return c.json({ error: recovery }, 502);
  }
});

repoRoutes.delete("/api/repos/:id", async (c) => {
  const id = c.req.param("id");
  try {
    await prisma.trackedRepo.delete({ where: { id } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
      return c.json({ error: "repository has managed workspaces" }, 409);
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      return c.json({ error: "repo not found" }, 404);
    }
    console.error("Failed to delete repository:", error);
    return c.json({ error: "Failed to delete repository" }, 500);
  }
  return c.json({ ok: true });
});

repoRoutes.get("/api/repos/:id/status", async (c) => {
  const found = await repoAbsPath(c.req.param("id"));
  if (!found) return c.json({ error: "repo not found" }, 404);
  try {
    return c.json(await loadRepoStatus(found.abs));
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "git status failed" }, 500);
  }
});

repoRoutes.get("/api/repos/:id/diff", async (c) => {
  const found = await repoAbsPath(c.req.param("id"));
  if (!found) return c.json({ error: "repo not found" }, 404);
  const { abs } = found;

  const file = c.req.query("file") ?? "";
  const staged =
    c.req.query("staged") === "1" || c.req.query("staged") === "true";
  if (!file || file.includes("\0")) {
    return c.json({ error: "file query param is required" }, 400);
  }
  const absFile = path.resolve(abs, file);
  const fileParts = file.split(/[\\/]+/);
  if (
    absFile === abs ||
    !absFile.startsWith(abs + path.sep) ||
    fileParts.includes(".git")
  ) {
    return c.json({ error: "file must resolve inside the repo" }, 400);
  }

  try {
    return c.json(await loadRepoDiff(abs, file, staged, { mayRead: fileCheck(c) }));
  } catch (error) {
    if (error instanceof RefusedRepoDiffError) return refuseFile(c);
    const message = error instanceof Error ? error.message : "diff failed";
    const status = error instanceof StaleRepoDiffError ? 404
      : message === "symlinks and non-files cannot be diffed" ? 400
        : 500;
    return c.json({ error: message }, status);
  }
});
