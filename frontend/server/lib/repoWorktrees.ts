/**
 * Linked Git worktree discovery for /repos (TASK-1837).
 *
 * Bot work lives in linked worktrees of tracked repositories. The repository's
 * own registrations (`<git dir>/worktrees/<name>`) are the authority; directory
 * names are never globbed. Each readable one becomes a read-only entry nested
 * under its parent.
 *
 * A registration records the absolute path its creator saw. A bot's container
 * mounts the same folder elsewhere, so that path often doesn't exist here and
 * plain Git calls the checkout "prunable" (TASK-3722: nearly all bot work was
 * invisible). The recorded path is therefore mapped into the folder this server
 * can see, and accepted only when the checkout's own `.git` file points back at
 * the same registration.
 */

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { registerCheckout } from "./checkoutGit";

export type GitRunner = (
  cwd: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string; code: number | null }>;

/** Stable, URL-safe id for a linked worktree, scoped to its parent repo. */
export function worktreeId(parentId: string, hostPath: string): string {
  const digest = createHash("sha256").update(hostPath).digest("hex").slice(0, 16);
  return `wt-${parentId}-${digest}`;
}

/** Parent repo id embedded in a worktree id (null for an ordinary repo id). */
export function worktreeParentId(id: string): string | null {
  const match = /^wt-(.+)-[0-9a-f]{16}$/.exec(id);
  return match ? match[1] : null;
}

/**
 * Display-only attribution from `<owner>/TASK-N-slug` and legacy
 * `.wt-<repo>-<owner>` or `.wt-<repo>-<owner>-TASK-N` paths. When both
 * conventions claim identity, they must agree. Conflicts stay unowned;
 * detached trees retain the identity encoded in a valid path.
 */
export function worktreeOwnership(
  branch: string | null,
  dirName: string,
  repoDirName: string,
): { owner: string | null; task: string | null } {
  const unowned = { owner: null, task: null };
  const prefix = `.wt-${repoDirName}-`;
  const namedPath = dirName.startsWith(prefix);
  const pathMatch = namedPath
    ? /^([a-z][a-z0-9-]*)(?:-(TASK-[1-9][0-9]*))?$/.exec(dirName.slice(prefix.length))
    : null;
  // A malformed convention path cannot be rescued by a conflicting branch.
  if (namedPath && !pathMatch) return unowned;
  if (branch === null) return pathMatch ? { owner: pathMatch[1], task: pathMatch[2] ?? null } : unowned;
  const branchMatch = /^([a-z][a-z0-9-]*)\/(TASK-[1-9][0-9]*)(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?$/.exec(branch);
  if (!branchMatch) return unowned;
  if (pathMatch && (pathMatch[1] !== branchMatch[1] || (pathMatch[2] && pathMatch[2] !== branchMatch[2]))) {
    return unowned;
  }
  return { owner: branchMatch[1], task: branchMatch[2] };
}

export type BranchClaim = { bot: string; task: string | null };

/**
 * Whose copy this is, for edits no recorded turn explains (TASK-3776): the bot
 * and task its branch names (`<bot>/TASK-N-slug`), else the bot its folder is
 * named after (`.wt-<repo>-<bot>`). Only a bot that exists counts, and a branch
 * and folder naming different bots claim nothing.
 */
export function branchClaim(
  branch: string | null,
  dirName: string,
  repoDirName: string,
  bots: ReadonlySet<string>,
): BranchClaim | null {
  const prefix = `.wt-${repoDirName}-`;
  const folder = dirName.startsWith(prefix) ? dirName.slice(prefix.length) : "";
  const folderBot = [...bots].find((bot) => folder === bot || folder.startsWith(`${bot}-TASK-`)) ?? null;
  const [, name = null, task = null] = /^([^/]+)\/(TASK-[1-9][0-9]*(?![0-9A-Za-z]))?/.exec(branch ?? "") ?? [];
  const branchBot = name && bots.has(name) ? name : null;
  if (branchBot && folderBot && branchBot !== folderBot) return null;
  if (task) return branchBot ? { bot: branchBot, task } : null;
  return folderBot ? { bot: folderBot, task: null } : null;
}

export type DiscoveredWorktree = {
  id: string;
  parentId: string;
  /** Real path, inside the host dev root. */
  abs: string;
  /** The path its creator recorded; differs from `abs` when they see the folder elsewhere. */
  recordedPath: string;
  /** Its registration in the parent (`<git dir>/worktrees/<name>`). */
  gitDir: string;
  /** Path relative to the host dev root, for display. */
  relativePath: string;
  name: string;
  branch: string | null;
  head: string | null;
  owner: string | null;
  task: string | null;
};

export type WorktreeDiscovery = {
  worktrees: DiscoveredWorktree[];
  /** Registered checkouts kept in a folder this server cannot see. */
  unreadable: Array<{ recordedPath: string; branch: string | null }>;
};

async function readLine(file: string): Promise<string | null> {
  return fs.readFile(file, "utf8").then((text) => text.trim() || null, () => null);
}

/** The repository's shared Git directory, from a checkout's `.git` directory or file. */
export async function commonGitDir(checkout: string): Promise<string | null> {
  const dotGit = path.join(checkout, ".git");
  const stat = await fs.stat(dotGit).catch(() => null);
  if (!stat) return null;
  if (stat.isDirectory()) return fs.realpath(dotGit);
  const pointer = (await readLine(dotGit))?.replace(/^gitdir:\s*/, "");
  if (!pointer) return null;
  const gitDir = path.resolve(checkout, pointer);
  const common = await readLine(path.join(gitDir, "commondir"));
  return fs.realpath(common ? path.resolve(gitDir, common) : gitDir).catch(() => null);
}

/** `<repo folder>/.git/worktrees/<name>`: what two views of one registration share. */
function registrationKey(gitDir: string): string {
  return path.resolve(gitDir).split(path.sep).slice(-4).join("/");
}

/**
 * Where a recorded checkout path is visible under `root`: the path itself, else
 * its longest tail that exists there. Only a folder whose `.git` file points
 * back at `gitDir` counts, so a same-named folder is never mistaken for it.
 */
async function locateCheckout(root: string, recorded: string, gitDir: string): Promise<string | null> {
  const parts = recorded.split("/").filter(Boolean);
  const candidates = [recorded, ...parts.map((_, index) => path.join(root, ...parts.slice(index)))];
  for (const candidate of candidates) {
    const real = await fs.realpath(candidate).catch(() => null);
    if (!real || !real.startsWith(root + path.sep)) continue;
    const pointer = (await readLine(path.join(real, ".git")))?.replace(/^gitdir:\s*/, "");
    if (pointer && registrationKey(path.resolve(real, pointer)) === registrationKey(gitDir)) return real;
  }
  return null;
}

/**
 * Registers one linked checkout of the repository at `parentAbs`, for a caller
 * that knows its folder and can't count on discovery having run. Returns the
 * folder to run Git in, or null when it isn't this repository's checkout.
 */
export async function openWorktree(parentAbs: string, checkout: string): Promise<string | null> {
  const real = await fs.realpath(checkout).catch(() => null);
  const common = await commonGitDir(parentAbs);
  const pointer = real && (await readLine(path.join(real, ".git")))?.replace(/^gitdir:\s*/, "");
  if (!real || !common || !pointer) return null;
  const gitDir = path.join(common, "worktrees", path.basename(pointer));
  const recordedGit = await readLine(path.join(gitDir, "gitdir"));
  // Both must name each other: a registration's name can be used again.
  if (!recordedGit || path.basename(path.dirname(recordedGit)) !== path.basename(real)
    || registrationKey(path.resolve(real, pointer)) !== registrationKey(gitDir)) return null;
  registerCheckout(real, gitDir);
  return real;
}

/**
 * Linked worktrees of one tracked repository, minus its main checkout and any
 * path in `excludeRealPaths` (e.g. a worktree tracked on its own). Each one is
 * registered with `checkoutGit`, so Git can open it here.
 */
export async function discoverWorktrees(options: {
  parent: { id: string; name: string };
  parentAbs: string;
  hostRoot: string | null;
  excludeRealPaths?: ReadonlySet<string>;
}): Promise<WorktreeDiscovery> {
  const { parent, parentAbs, hostRoot } = options;
  const none: WorktreeDiscovery = { worktrees: [], unreadable: [] };
  const root = hostRoot ? await fs.realpath(hostRoot).catch(() => null) : null;
  const common = await commonGitDir(parentAbs);
  if (!root || !common) return none;
  const parentReal = await fs.realpath(parentAbs).catch(() => parentAbs);
  const repoDirName = path.basename(parentReal);
  const names = await fs.readdir(path.join(common, "worktrees")).catch(() => [] as string[]);
  const seen = new Set<string>();
  const worktrees: DiscoveredWorktree[] = [];
  const missing: Array<{ recordedPath: string; branch: string | null }> = [];
  /** Folders (as recorded) that map into `root`: a missing checkout there is gone, not hidden. */
  const visiblePrefixes = new Set<string>([root]);
  for (const name of names) {
    const gitDir = path.join(common, "worktrees", name);
    const [recordedGit, headLine] = await Promise.all([readLine(path.join(gitDir, "gitdir")), readLine(path.join(gitDir, "HEAD"))]);
    if (!recordedGit) continue;
    // Newer Git may record it relative to the registration.
    const recordedPath = path.dirname(path.resolve(gitDir, recordedGit));
    const branch = headLine?.startsWith("ref: refs/heads/") ? headLine.slice("ref: refs/heads/".length) : null;
    const real = await locateCheckout(root, recordedPath, gitDir);
    if (!real) {
      missing.push({ recordedPath, branch });
      continue;
    }
    const relativePath = path.relative(root, real).split(path.sep).join("/");
    if (recordedPath.endsWith(`/${relativePath}`)) visiblePrefixes.add(recordedPath.slice(0, -relativePath.length - 1));
    if (real === parentReal || seen.has(real) || options.excludeRealPaths?.has(real)) continue;
    seen.add(real);
    registerCheckout(real, gitDir);
    const dirName = path.basename(real);
    const { owner, task } = worktreeOwnership(branch, dirName, repoDirName);
    worktrees.push({
      id: worktreeId(parent.id, real),
      parentId: parent.id,
      abs: real,
      recordedPath,
      gitDir,
      relativePath,
      name: `${parent.name} · ${owner ?? dirName}`,
      branch,
      head: headLine && /^[0-9a-f]{40,64}$/.test(headLine) ? headLine : null,
      owner,
      task,
    });
  }
  return {
    worktrees: worktrees.sort((a, b) => a.name.localeCompare(b.name) || a.abs.localeCompare(b.abs)),
    unreadable: missing.filter((entry) =>
      ![...visiblePrefixes].some((prefix) => entry.recordedPath.startsWith(`${prefix}/`))),
  };
}

/** Commits on HEAD not in `base`, and the reverse; null when `base` doesn't resolve. */
export async function aheadBehind(
  abs: string,
  base: string | null,
  git: GitRunner,
): Promise<{ ahead: number; behind: number } | null> {
  if (!base) return null;
  const r = await git(abs, ["rev-list", "--left-right", "--count", `${base}...HEAD`]);
  if (r.code !== 0) return null;
  const [behind, ahead] = r.stdout.trim().split(/\s+/).map((n) => parseInt(n, 10));
  if (!Number.isFinite(ahead) || !Number.isFinite(behind)) return null;
  return { ahead, behind };
}
