/**
 * Git reads over tracked repos bind-mounted at REPOS_ROOT: which checkouts
 * exist, their status, and one file's diff. The routes in routes/repos*.ts and
 * the changes page's work service both read through here.
 */

import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { registerCheckout } from "./checkoutGit";
import { prisma } from "./prisma";
import { readBlob, runGit, type GitResult } from "./git";
import { pathInside, realPathInside } from "./repoFileBoundary";
import { MAX_FILE_BYTES, readWorktreeFile, type MayRead } from "./readRepoFile";
import {
  aheadBehind,
  discoverWorktrees,
  worktreeParentId,
  type DiscoveredWorktree,
  type WorktreeDiscovery,
} from "./repoWorktrees";

export const REPOS_ROOT = process.env.REPOS_ROOT || "/repos";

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
export function resolveRepoPath(rel: string): string | null {
  const normalized = path.normalize(rel).replace(/^([/\\])+/, "");
  const abs = path.resolve(REPOS_ROOT, normalized);
  const root = path.resolve(REPOS_ROOT);
  if (!pathInside(root, abs)) return null;
  return abs;
}

/**
 * Where bots work while computer access is off, one folder per bot and person
 * (TASK-5058). The same path the bots see. Its repositories are tracked by their
 * whole path; everything in REPOS_ROOT is tracked by its path inside it.
 */
export const BOT_FOLDERS_ROOT = process.env.BOT_FOLDERS_ROOT || "/workspace";

/** The bot's folder for one person that this path is inside, or null outside BOT_FOLDERS_ROOT. */
export function botFolderOf(abs: string): string | null {
  const [bot, person, ...inside] = path.relative(BOT_FOLDERS_ROOT, abs).split(path.sep);
  return path.isAbsolute(abs) && bot && bot !== ".." && person && inside.length ? path.join(BOT_FOLDERS_ROOT, bot, person) : null;
}

/** A tracked repo's folder, and the folder it may not lead out of. */
function trackedRepoPlace(tracked: string): { root: string; candidate: string } | null {
  const botFolder = botFolderOf(path.normalize(tracked));
  if (botFolder) return { root: botFolder, candidate: path.normalize(tracked) };
  const candidate = resolveRepoPath(tracked);
  return candidate ? { root: REPOS_ROOT, candidate } : null;
}

async function trackedRepoAbsPath(id: string): Promise<{ abs: string; repo: { id: string; name: string; path: string } } | null> {
  const repo = await prisma.trackedRepo.findUnique({ where: { id } });
  if (!repo) return null;
  const place = trackedRepoPlace(repo.path);
  const abs = place && await realPathInside(place.root, place.candidate);
  if (!abs) return null;
  if (botFolderOf(abs)) {
    // A walled-off bot writes this repository's config, and `core.worktree` there
    // could make Git show any file this server can read. So Git is told both folders.
    const gitDir = path.join(abs, ".git");
    if (!(await fs.lstat(gitDir).catch(() => null))?.isDirectory()) return null;
    registerCheckout(abs, gitDir);
  }
  return { abs, repo };
}

/**
 * Every checkout registered with one tracked repo (TASK-1837), read-only.
 * Checkouts must resolve inside the dev root: the host path compose mounts, or
 * REPOS_ROOT where no host path is set. Those of a repo in a bot's folder must
 * resolve inside that folder. One tracked as its own repo is left to that entry.
 */
export async function discoverRepoCheckouts(
  repo: { id: string; name: string },
  abs: string,
): Promise<WorktreeDiscovery> {
  const botFolder = botFolderOf(abs);
  const hostRoot = botFolder ?? reposHostRoot() ?? REPOS_ROOT;
  const tracked = await prisma.trackedRepo.findMany({ select: { path: true } });
  const exclude = new Set<string>();
  for (const entry of tracked) {
    const place = trackedRepoPlace(entry.path);
    if (!place || place.root !== (botFolder ?? REPOS_ROOT)) continue;
    const visible = path.join(hostRoot, path.relative(path.resolve(place.root), place.candidate));
    exclude.add(await fs.realpath(visible).catch(() => visible));
  }
  return discoverWorktrees({ parent: repo, parentAbs: abs, hostRoot, excludeRealPaths: exclude });
}

export async function repoWorktrees(repo: { id: string; name: string }, abs: string): Promise<DiscoveredWorktree[]> {
  return (await discoverRepoCheckouts(repo, abs)).worktrees;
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
  /** HEAD and index object ids (tracked files): with size and mtime, this entry's exact version. */
  rev?: string;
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

export function parseStatusV2(out: string): {
  branch: string;
  /** Checked-out commit; null before the first one. */
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: FileEntry[];
} {
  let branch = "";
  let head: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const files: FileEntry[] = [];

  for (const line of out.split("\n")) {
    if (line.startsWith("# branch.head ")) {
      branch = line.slice("# branch.head ".length);
    } else if (line.startsWith("# branch.oid ")) {
      const oid = line.slice("# branch.oid ".length);
      head = /^[0-9a-f]{40,64}$/.test(oid) ? oid : null;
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
        rev: `${parts[5] ?? ""}:${parts[6] ?? ""}`,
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
    else if (line.startsWith("u ")) {
      // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>: a merge conflict is
      // unfinished work, never a clean folder.
      const parts = line.slice(2).split(" ");
      files.push({
        path: parts.slice(9).join(" "),
        status: "U",
        staged: false,
        submodule: (parts[1] ?? "").startsWith("S"),
        added: null,
        deleted: null,
        rev: parts.slice(6, 9).join(":"),
      });
    }
  }
  return { branch, head, upstream, ahead, behind, files };
}

/**
 * Folders bots keep scratch files and their own checkouts in. Untracked files
 * under them are counted apart, never listed as changes; tracked files there
 * still show, and a registered checkout inside one is read as its own tree.
 */
export const SCRATCH_DIRS = [".agent-work", ".worktrees"] as const;

let scratchExcludes: Promise<string> | null = null;

/** An excludes file for SCRATCH_DIRS (so Git never walks them) plus the user's own global ignores. */
function scratchExcludesFile(): Promise<string> {
  return scratchExcludes ??= (async () => {
    const configured = (await runGit("/", ["config", "--global", "--type=path", "--get", "core.excludesFile"])).stdout.trim();
    const own = await fs.readFile(configured || path.join(os.homedir(), ".config/git/ignore"), "utf8").catch(() => "");
    const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "bawthub-git-")), "excludes");
    await fs.writeFile(file, `${own.trimEnd()}\n${SCRATCH_DIRS.map((dir) => `/${dir}/`).join("\n")}\n`);
    return file;
  })().catch((error: unknown) => {
    scratchExcludes = null;
    throw error;
  });
}

/** A dumped-in folder can list hundreds of thousands of paths. */
const MAX_LISTING_BUFFER = 64 * 1024 * 1024;

/** runGit for commands that list untracked files. */
export async function runTreeGit(abs: string, args: string[]): Promise<GitResult> {
  return runGit(abs, ["-c", `core.excludesFile=${await scratchExcludesFile()}`, ...args], MAX_LISTING_BUFFER);
}

/** Untracked files in the scratch folders. A checkout nested there counts as nothing. */
export async function countScratchFiles(abs: string): Promise<number> {
  const listed = await runGit(abs, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...SCRATCH_DIRS]);
  return listed.code === 0 ? listed.stdout.split("\0").filter((file) => file && !file.endsWith("/")).length : 0;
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
  const ls = await runTreeGit(abs, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  ]);
  // A folder shown without its files would look fully listed.
  if (ls.code !== 0) throw new Error(ls.stderr.trim() || "new files could not be listed");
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
  const status = await runTreeGit(abs, [
    "status",
    "--porcelain=v2",
    "--branch",
    "--no-renames",
  ]);
  if (status.code !== 0) return null;
  return expandUntrackedDirs(abs, parseStatusV2(status.stdout).files);
}

/** Untracked files read for a line count; a dumped-in folder must not stall the scan. */
const MAX_COUNTED_UNTRACKED = 2_000;

/** Line counts of new files by absolute path, so a pass reads only the ones that changed. */
const lineCounts = new Map<string, { version: string; lines: number | null }>();
const MAX_LINE_COUNTS = 10_000;

/** Lines in a new file; null when it isn't text or is too big to read whole. */
async function countLines(root: string, file: string): Promise<number | null> {
  const abs = path.join(root, file);
  const stat = await fs.lstat(abs).catch(() => null);
  const version = stat ? `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : "";
  const known = lineCounts.get(abs);
  if (stat && known?.version === version) return known.lines;
  const read = await readWorktreeFile(root, file);
  const lines = read.kind !== "text" || read.truncated ? null
    : read.text.length === 0 ? 0 : read.text.split("\n").length - (read.text.endsWith("\n") ? 1 : 0);
  lineCounts.delete(abs);
  if (stat) {
    lineCounts.set(abs, { version, lines });
    if (lineCounts.size > MAX_LINE_COUNTS) lineCounts.delete(lineCounts.keys().next().value!);
  }
  return lines;
}

export type RepoStatusData = {
  branch: string;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: FileEntry[];
};

export async function loadRepoStatus(abs: string): Promise<RepoStatusData> {
  const [statusR, unstagedNum, stagedNum] = await Promise.all([
    runTreeGit(abs, ["status", "--porcelain=v2", "--branch", "--no-renames"]),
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

  let counted = 0;
  for (const file of parsed.files) {
    const stats = file.staged ? stagedStats.get(file.path) : unstagedStats.get(file.path);
    if (stats) {
      file.added = stats.added;
      file.deleted = stats.deleted;
    } else if (file.status === "?" && counted++ < MAX_COUNTED_UNTRACKED) {
      const lines = await countLines(abs, file.path);
      if (lines !== null) {
        file.added = lines;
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

/** `mayRead` said no to the file in the folder. */
export class RefusedRepoDiffError extends Error {}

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
  options: {
    /** The file's entry from a status read just now; skips reading status again. */
    known?: Pick<FileEntry, "status">;
    /** Asked before the folder's copy is read; Git's own copies need no asking. */
    mayRead?: MayRead | null;
  } = {},
): Promise<RepoDiffData> {
  let entry = options.known;
  if (!entry) {
    const currentFiles = await dirtyFiles(abs);
    if (!currentFiles) throw new Error("git status failed");
    entry = currentFiles.find(
      (candidate) => candidate.path === file && candidate.staged === staged,
    );
  }
  if (!entry) throw new StaleRepoDiffError();
  const isUntracked = entry.status === "?";

  let oldText = "";
  let truncated = false;
  // Git has nothing to compare a new file with, so none is started for it.
  if (!isUntracked) {
    const numstatArgs = staged
      ? ["diff", "--numstat", "--cached", "--no-renames", "--", file]
      : ["diff", "--numstat", "--no-renames", "--", file];
    const num = await runGit(abs, numstatArgs);
    const numLine = num.stdout.split("\n").find((line) => line.trim().length > 0);
    if (numLine?.startsWith("-\t-")) {
      return { oldText: "", newText: "", binary: true, truncated: false };
    }
    const blob = await readBlob(abs, staged ? `HEAD:${file}` : `:${file}`, MAX_FILE_BYTES);
    oldText = blob.text;
    truncated ||= blob.truncated;
  }

  let newText = "";
  if (staged) {
    const blob = await readBlob(abs, `:${file}`, MAX_FILE_BYTES);
    newText = blob.text;
    truncated ||= blob.truncated;
  } else {
    const worktree = await readWorktreeFile(abs, file, options.mayRead);
    if (worktree.kind === "refused") throw new RefusedRepoDiffError();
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
