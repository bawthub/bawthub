/**
 * Git working-tree viewer routes (TASK-634) — /api/repos.
 *
 * Read-only git status/diff over tracked repos bind-mounted at /repos:ro in
 * the frontend container. All git invocations use execFile (never shell
 * strings), paths after `--`, 10s timeout, 1 MB read cap per side.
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

import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
import { Hono } from "hono";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import type { AppEnv } from "../lib/env";
import { cloneWorkspace, WorkspaceCloneError } from "../lib/workspaceClone";
import { mapLimit } from "../lib/mapLimit";
import { beginScan, type ScanTracker } from "../lib/workspaceScanProgress";
import { pathInside, realPathInside } from "../lib/repoFileBoundary";
import { MAX_FILE_BYTES, readWorktreeFile } from "../lib/readRepoFile";
import { createRepoFileRoutes } from "./repos-files";
export { readWorktreeFile } from "../lib/readRepoFile";
import {
  aheadBehind,
  discoverWorktrees,
  worktreeParentId,
  type DiscoveredWorktree,
} from "../lib/repoWorktrees";

export const repoRoutes = new Hono<AppEnv>();

const REPOS_ROOT = process.env.REPOS_ROOT || "/repos";
const GIT_TIMEOUT_MS = 10_000;
const MAX_BUFFER = 8 * 1024 * 1024; // generous ceiling; per-file reads are capped separately
repoRoutes.route("/", createRepoFileRoutes(REPOS_ROOT, async (id) => {
  const resolved = await repoAbsPath(id);
  // Linked worktrees may also have a host-path alias. Reads use only the
  // equivalent relative path in the existing REPOS_ROOT mount.
  const abs = resolved ? resolveRepoPath(resolved.repo.path) : null;
  return abs ? { abs } : null;
}));

type GitResult = { stdout: string; stderr: string; code: number | null };

export function runGit(
  cwd: string,
  args: string[],
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-c", "safe.directory=*", ...args],
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      },
      (error, stdout, stderr) => {
        if (error && (error as NodeJS.ErrnoException).code === "ENOENT") {
          reject(new Error("git is not installed in this container"));
          return;
        }
        // Non-zero exit is often meaningful data (e.g. no upstream); return it.
        const code =
          error && typeof error.code === "number" ? error.code : error ? 1 : 0;
        resolve({ stdout: String(stdout), stderr: String(stderr), code });
      },
    );
  });
}

/**
 * Host directory bind-mounted at REPOS_ROOT. Compose mounts and passes the same
 * REPOS_HOST_ROOT (TASK-1169 S2c), so this never asks Docker. null when unset;
 * callers then show repo-relative paths.
 */
function reposHostRoot(): string | null {
  return process.env.REPOS_HOST_ROOT?.trim() || null;
}

/** Map a container path under REPOS_ROOT to its real host path (null if unknown). */
export async function toHostPath(abs: string): Promise<string | null> {
  const hostRoot = reposHostRoot();
  const rel = path.relative(path.resolve(REPOS_ROOT), abs);
  if (!hostRoot || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel ? path.posix.join(hostRoot, rel.split(path.sep).join("/")) : hostRoot;
}

/** Resolve a tracked repo's path safely inside REPOS_ROOT. */
function resolveRepoPath(rel: string): string | null {
  const normalized = path.normalize(rel).replace(/^([/\\])+/, "");
  const abs = path.resolve(REPOS_ROOT, normalized);
  const root = path.resolve(REPOS_ROOT);
  if (!pathInside(root, abs)) return null;
  return abs;
}

async function trackedRepoAbsPath(id: string): Promise<{ abs: string; repo: { id: string; name: string; path: string } } | null> {
  const repo = await prisma.trackedRepo.findUnique({ where: { id } });
  if (!repo) return null;
  const candidate = resolveRepoPath(repo.path);
  if (!candidate) return null;
  const abs = await realPathInside(REPOS_ROOT, candidate);
  if (!abs) return null;
  return { abs, repo };
}

/**
 * Linked worktrees of one tracked repo (TASK-1837), read-only. Paths must
 * resolve inside the host dev root, which compose mounts at its own path so
 * the worktrees' absolute `.git` pointers open. A worktree tracked as its own
 * repo is left to that entry.
 */
export async function repoWorktrees(
  repo: { id: string; name: string },
  abs: string,
): Promise<DiscoveredWorktree[]> {
  const hostRoot = reposHostRoot();
  if (!hostRoot) return [];
  const tracked = await prisma.trackedRepo.findMany({ select: { path: true } });
  const exclude = new Set<string>();
  for (const entry of tracked) {
    const candidate = resolveRepoPath(entry.path);
    const host = candidate ? await toHostPath(candidate) : null;
    if (host) exclude.add(await fs.realpath(host).catch(() => host));
  }
  return discoverWorktrees({ parent: repo, parentAbs: abs, hostRoot, git: runGit, excludeRealPaths: exclude });
}

/** Tracked repo, or a discovered linked worktree of one (id from repoWorktrees). */
export async function repoAbsPath(id: string): Promise<{ abs: string; repo: { id: string; name: string; path: string } } | null> {
  const parentId = worktreeParentId(id);
  if (!parentId) return trackedRepoAbsPath(id);
  const parent = await trackedRepoAbsPath(parentId);
  if (!parent) return null;
  const worktree = (await repoWorktrees(parent.repo, parent.abs)).find((entry) => entry.id === id);
  if (!worktree) return null;
  return { abs: worktree.abs, repo: { id: worktree.id, name: worktree.name, path: worktree.relativePath } };
}

/**
 * Worktree branches are usually local-only; without their own upstream,
 * ahead/behind are measured against the parent's upstream.
 */
export async function worktreeAheadBehind(
  abs: string,
  ownUpstream: string | null,
  parentUpstream: string | null,
): Promise<{ ahead: number; behind: number; base: string | null } | null> {
  const base = ownUpstream ?? parentUpstream;
  const counts = await aheadBehind(abs, base, runGit);
  return counts ? { ...counts, base } : null;
}

// ── Porcelain v2 parsing ─────────────────────────────────────────────

export type FileEntry = {
  path: string;
  origPath?: string; // rename source
  status: string; // M, A, D, R, T, ? (untracked), ! (ignored — not surfaced)
  staged: boolean;
  submodule: boolean;
  added: number | null; // numstat; null = binary
  deleted: number | null;
};

function parseNumstat(
  out: string,
): Map<string, { added: number | null; deleted: number | null }> {
  const map = new Map<string, { added: number | null; deleted: number | null }>();
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    const tab1 = line.indexOf("\t");
    const tab2 = line.indexOf("\t", tab1 + 1);
    if (tab1 < 0 || tab2 < 0) continue;
    const a = line.slice(0, tab1);
    const d = line.slice(tab1 + 1, tab2);
    const file = line.slice(tab2 + 1);
    map.set(file, {
      added: a === "-" ? null : parseInt(a, 10),
      deleted: d === "-" ? null : parseInt(d, 10),
    });
  }
  return map;
}

function parseStatusV2(out: string): {
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: FileEntry[];
} {
  let branch = "";
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const files: FileEntry[] = [];

  for (const line of out.split("\n")) {
    if (line.startsWith("# branch.head ")) {
      branch = line.slice("# branch.head ".length);
    } else if (line.startsWith("# branch.upstream ")) {
      upstream = line.slice("# branch.upstream ".length);
    } else if (line.startsWith("# branch.ab ")) {
      const m = line.match(/\+(\d+) -(\d+)/);
      if (m) {
        ahead = parseInt(m[1], 10);
        behind = parseInt(m[2], 10);
      }
    } else if (line.startsWith("1 ") || line.startsWith("2 ")) {
      // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
      // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\t<origPath>
      const isRename = line.startsWith("2 ");
      const parts = line.slice(2).split(" ");
      const xy = parts[0] ?? "..";
      const sub = parts[1] ?? "";
      const pathField = isRename ? parts.slice(8).join(" ") : parts.slice(7).join(" ");
      const [filePath, origPath] = pathField.split("\t");
      const x = xy[0];
      const y = xy[1];
      const submodule = sub.startsWith("S");
      const base = {
        path: filePath ?? "",
        origPath: isRename ? origPath : undefined,
        submodule,
        added: null,
        deleted: null,
      };
      // A file can carry BOTH staged and unstaged changes — emit one row per
      // side so the Staged/Changes groups (and their diffs) stay honest.
      if (x !== ".") {
        files.push({
          ...base,
          status: isRename ? "R" : x === "u" ? "U" : x,
          staged: true,
        });
      }
      if (y !== "." && !isRename) {
        files.push({ ...base, status: y === "u" ? "U" : y, staged: false });
      }
    } else if (line.startsWith("? ")) {
      files.push({
        path: line.slice(2),
        status: "?",
        staged: false,
        submodule: false,
        added: null,
        deleted: null,
      });
    }
    // "u " unmerged entries are skipped in v1 (conflict state).
  }
  return { branch, upstream, ahead, behind, files };
}

/**
 * Expand untracked directory entries (git collapses them to `dir/` when the
 * whole dir is untracked) into individual files via ls-files, so the UI can
 * list and diff each file. Tracked entries pass through untouched.
 */
async function expandUntrackedDirs(
  abs: string,
  files: FileEntry[],
): Promise<FileEntry[]> {
  const hasDir = files.some((f) => f.status === "?" && f.path.endsWith("/"));
  if (!hasDir) return files;
  const ls = await runGit(abs, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  if (ls.code !== 0) return files;
  const untracked = ls.stdout.split("\0").filter((p) => p.length > 0);
  const out = files.filter((f) => f.status !== "?");
  for (const p of untracked) {
    out.push({
      path: p,
      status: "?",
      staged: false,
      submodule: false,
      added: null,
      deleted: null,
    });
  }
  return out;
}

export async function dirtyFiles(abs: string): Promise<FileEntry[] | null> {
  const status = await runGit(abs, [
    "status",
    "--porcelain=v2",
    "--branch",
    "--no-renames",
  ]);
  if (status.code !== 0) return null;
  return expandUntrackedDirs(abs, parseStatusV2(status.stdout).files);
}

async function lastCommit(abs: string): Promise<{
  sha: string;
  subject: string;
  committedAt: string;
} | null> {
  const r = await runGit(abs, ["log", "-1", "--format=%H%x00%s%x00%cI"]);
  if (r.code !== 0 || !r.stdout.trim()) return null;
  const [sha, subject, committedAt] = r.stdout.trim().split("\0");
  return { sha, subject, committedAt };
}

async function repoSummary(abs: string) {
  const status = await runGit(abs, [
    "status",
    "--porcelain=v2",
    "--branch",
    "--no-renames",
  ]);
  if (status.code !== 0) {
    return { error: status.stderr.trim() || "git status failed" };
  }
  const parsed = parseStatusV2(status.stdout);
  parsed.files = await expandUntrackedDirs(abs, parsed.files);
  const commit = await lastCommit(abs);
  return {
    branch: parsed.branch,
    upstream: parsed.upstream,
    ahead: parsed.ahead,
    behind: parsed.behind,
    changed: new Set(parsed.files.map((file) => file.path)).size,
    lastCommit: commit,
  };
}

export type RepoStatusData = {
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: FileEntry[];
};

export async function loadRepoStatus(abs: string): Promise<RepoStatusData> {
  const [statusR, unstagedNum, stagedNum] = await Promise.all([
    runGit(abs, ["status", "--porcelain=v2", "--branch", "--no-renames"]),
    runGit(abs, ["diff", "--numstat", "--no-renames"]),
    runGit(abs, ["diff", "--numstat", "--cached", "--no-renames"]),
  ]);
  if (statusR.code !== 0) {
    throw new Error(statusR.stderr.trim() || "git status failed");
  }
  const parsed = parseStatusV2(statusR.stdout);
  parsed.files = await expandUntrackedDirs(abs, parsed.files);
  const unstagedStats = parseNumstat(unstagedNum.stdout);
  const stagedStats = parseNumstat(stagedNum.stdout);

  for (const file of parsed.files) {
    const stats = file.staged ? stagedStats.get(file.path) : unstagedStats.get(file.path);
    if (stats) {
      file.added = stats.added;
      file.deleted = stats.deleted;
    } else if (file.status === "?") {
      const worktree = await readWorktreeFile(abs, file.path);
      if (worktree.kind === "text" && !worktree.truncated) {
        file.added = worktree.text.length === 0
          ? 0
          : worktree.text.split("\n").length - (worktree.text.endsWith("\n") ? 1 : 0);
      }
    }
  }
  return parsed;
}

export type RepoDiffData = {
  oldText: string;
  newText: string;
  binary: boolean;
  truncated: boolean;
  unchanged?: boolean;
};

export class UnsupportedRepoDiffError extends Error {
  constructor() {
    super("symlinks and non-files cannot be diffed");
    this.name = "UnsupportedRepoDiffError";
  }
}

/**
 * The first MAX_FILE_BYTES of a blob, streamed: reading the whole blob through
 * runGit failed past its 8 MB buffer and the old side read as empty (all-new).
 * A missing ref (e.g. no HEAD version) reads as empty, not truncated.
 */
function readBlob(abs: string, ref: string): Promise<{ text: string; truncated: boolean }> {
  return new Promise((resolve) => {
    const child = spawn("git", ["-c", "safe.directory=*", "cat-file", "blob", ref], {
      cwd: abs,
      timeout: GIT_TIMEOUT_MS,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (truncated) return;
      chunks.push(chunk);
      size += chunk.length;
      if (size > MAX_FILE_BYTES) {
        truncated = true;
        child.kill();
      }
    });
    child.on("error", () => resolve({ text: "", truncated: false }));
    child.on("close", (code) => {
      if (!truncated && code !== 0) {
        resolve({ text: "", truncated: false });
        return;
      }
      const bytes = Buffer.concat(chunks);
      resolve({ text: bytes.subarray(0, MAX_FILE_BYTES).toString("utf8"), truncated });
    });
  });
}

/** The file was committed, staged or reverted after the caller's status scan. */
export class StaleRepoDiffError extends Error {
  constructor() {
    super("file is not a visible dirty entry");
    this.name = "StaleRepoDiffError";
  }
}

export async function loadRepoDiff(
  abs: string,
  file: string,
  staged: boolean,
): Promise<RepoDiffData> {
  const currentFiles = await dirtyFiles(abs);
  if (!currentFiles) throw new Error("git status failed");
  const entry = currentFiles.find(
    (candidate) => candidate.path === file && candidate.staged === staged,
  );
  if (!entry) throw new StaleRepoDiffError();
  const isUntracked = entry.status === "?";

  const numstatArgs = staged
    ? ["diff", "--numstat", "--cached", "--no-renames", "--", file]
    : ["diff", "--numstat", "--no-renames", "--", file];
  const num = await runGit(abs, numstatArgs);
  const numLine = num.stdout.split("\n").find((line) => line.trim().length > 0);
  if (!isUntracked && numLine?.startsWith("-\t-")) {
    return { oldText: "", newText: "", binary: true, truncated: false };
  }

  let oldText = "";
  let truncated = false;
  if (!isUntracked) {
    const blob = await readBlob(abs, staged ? `HEAD:${file}` : `:${file}`);
    oldText = blob.text;
    truncated ||= blob.truncated;
  }

  let newText = "";
  if (staged) {
    const blob = await readBlob(abs, `:${file}`);
    newText = blob.text;
    truncated ||= blob.truncated;
  } else {
    const worktree = await readWorktreeFile(abs, file);
    if (worktree.kind === "binary") {
      return { oldText: "", newText: "", binary: true, truncated: false };
    }
    if (worktree.kind === "unsupported") {
      throw new UnsupportedRepoDiffError();
    }
    if (worktree.kind === "text") {
      newText = worktree.text;
      truncated ||= worktree.truncated;
    }
  }

  return {
    oldText,
    newText,
    binary: false,
    truncated,
    // Equal prefixes of truncated sides say nothing about the rest of the file.
    unchanged: !truncated && oldText === newText,
  };
}

export function workspaceStatusFingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

// ── Routes ───────────────────────────────────────────────────────────

/** Parallel worktree summaries per repo on the list route. */
const LIST_WORKTREE_CONCURRENCY = 8;

repoRoutes.get("/api/repos", async (c) => {
  const repos = await prisma.trackedRepo.findMany({
    orderBy: { createdAt: "asc" },
  });
  const progress = beginScan("list", "Reading repositories", repos.length);
  try {
    return c.json({ repos: (await listRepos(repos, progress)).flat() });
  } finally {
    progress.end();
  }
});

async function listRepos(repos: Awaited<ReturnType<typeof prisma.trackedRepo.findMany>>, progress: ScanTracker) {
  return Promise.all(
    repos.map(async (repo) => {
      const tracked = { ...repo, kind: "repo" as const };
      const candidate = resolveRepoPath(repo.path);
      if (!candidate) return [{ ...tracked, summary: { error: "invalid path" } }];
      const abs = await realPathInside(REPOS_ROOT, candidate);
      if (!abs) return [{ ...tracked, summary: { error: "invalid path" } }];
      let summary: Awaited<ReturnType<typeof repoSummary>>;
      try {
        summary = await repoSummary(abs);
      } catch (err) {
        return [{ ...tracked, summary: { error: err instanceof Error ? err.message : "unavailable" } }];
      }
      // Linked worktrees follow their parent, read-only (TASK-1837).
      const parentUpstream = "upstream" in summary ? summary.upstream : null;
      const discovered = await repoWorktrees(repo, abs);
      progress.set({ phase: "Scanning", total: progress.total() + discovered.length, label: repo.name });
      progress.step();
      const worktrees = await mapLimit(discovered, LIST_WORKTREE_CONCURRENCY, async (worktree) => {
          const entry = {
            id: worktree.id,
            name: worktree.name,
            path: worktree.relativePath,
            createdAt: repo.createdAt,
            kind: "worktree" as const,
            parentId: repo.id,
            owner: worktree.owner,
            task: worktree.task,
          };
          try {
            const wtSummary = await repoSummary(worktree.abs);
            if ("error" in wtSummary) return { ...entry, summary: wtSummary };
            const counts = await worktreeAheadBehind(worktree.abs, wtSummary.upstream ?? null, parentUpstream ?? null);
            return {
              ...entry,
              summary: counts
                ? { ...wtSummary, ahead: counts.ahead, behind: counts.behind, upstream: counts.base }
                : wtSummary,
            };
          } catch (err) {
            return { ...entry, summary: { error: err instanceof Error ? err.message : "unavailable" } };
          } finally {
            // worktree.name is already "repo · bot"; the directory carries the task.
            progress.step(`${repo.name} · ${path.basename(worktree.abs)}`);
          }
        });
      return [{ ...tracked, summary }, ...worktrees];
    }),
  );
}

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
    result = reply.body as Record<string, unknown>;
    if (!result || typeof result !== "object" || Array.isArray(result)) result = {};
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
    // Do not relay backend detail: Git errors can contain remote URLs/tokens.
    if (response.status === 400) return c.json({ error: "Invalid repository URL, folder name or branch." }, 400);
    if (response.status === 409) return c.json({ error: "That folder already exists. Use Browse folders to add an existing repository." }, 409);
    if (response.status === 503) {
      const disconnected = result.code === "github_not_connected" || result.code === "GITHUB_NOT_CONNECTED";
      return c.json({
        error: disconnected ? "GitHub is not connected. Connect GitHub in Providers, then try again." : "Clone service is unavailable. Check the bridge and GitHub connection.",
        ...(disconnected ? { code: "github_not_connected" } : {}),
      }, 503);
    }
    if (response.status === 504) return c.json({ error: "Clone timed out. Check Browse folders before retrying." }, 504);
    const reason = typeof result.code === "string" ? CLONE_FAILURES[result.code] : undefined;
    // User-correctable failures are 4xx so the global 5xx "Server error" toast
    // stays quiet; the dialog shows the reason inline.
    const userStatus = result.code === "clone_no_access" ? 403
      : result.code === "clone_branch_not_found" ? 422 : 502;
    return c.json(reason
      ? { error: reason, code: result.code }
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
    return c.json(await loadRepoDiff(abs, file, staged));
  } catch (error) {
    const message = error instanceof Error ? error.message : "diff failed";
    const status = error instanceof StaleRepoDiffError ? 404
      : message === "symlinks and non-files cannot be diffed" ? 400
        : 500;
    return c.json({ error: message }, status);
  }
});
