/**
 * Linked Git worktree discovery for /repos (TASK-1837).
 *
 * Bot work lives in owned task/legacy linked worktrees of tracked repositories.
 * `git worktree list --porcelain` in the tracked checkout is the authority;
 * directory names are never globbed. Each usable linked worktree becomes a
 * read-only repository entry nested under its parent.
 *
 * A worktree's `.git` file holds an absolute host path, so Git can only open
 * it where the host dev root is visible at its host-identical path. Compose
 * mounts REPOS_HOST_ROOT at that same path; discovered paths must resolve
 * inside it. Anything else (bridge-only paths, snapshot/CI checkouts outside
 * the root, /tmp fixtures) is skipped.
 */

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export type GitRunner = (
  cwd: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string; code: number | null }>;

export type PorcelainWorktree = {
  path: string;
  head: string | null;
  /** Short branch name; null when detached or bare. */
  branch: string | null;
  bare: boolean;
  detached: boolean;
  locked: boolean;
  prunable: boolean;
};

/** Parse `git worktree list --porcelain` (one blank-line separated record per worktree). */
export function parseWorktreePorcelain(out: string): PorcelainWorktree[] {
  const records: PorcelainWorktree[] = [];
  let current: PorcelainWorktree | null = null;
  for (const line of out.split("\n")) {
    if (line.startsWith("worktree ")) {
      current = {
        path: line.slice("worktree ".length),
        head: null,
        branch: null,
        bare: false,
        detached: false,
        locked: false,
        prunable: false,
      };
      records.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("HEAD ")) current.head = line.slice("HEAD ".length) || null;
    else if (line.startsWith("branch ")) current.branch = line.slice("branch ".length).replace(/^refs\/heads\//, "");
    else if (line === "bare") current.bare = true;
    else if (line === "detached") current.detached = true;
    else if (line === "locked" || line.startsWith("locked ")) current.locked = true;
    else if (line === "prunable" || line.startsWith("prunable ")) current.prunable = true;
  }
  return records;
}

/** Stable, URL-safe id for a linked worktree, scoped to its parent repo. */
export function worktreeId(parentId: string, hostPath: string): string {
  const digest = createHash("sha256").update(hostPath).digest("hex").slice(0, 16);
  return `wt-${parentId}-${digest}`;
}

export function isWorktreeId(id: string): boolean {
  return /^wt-.+-[0-9a-f]{16}$/.test(id);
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

export type DiscoveredWorktree = {
  id: string;
  parentId: string;
  /** Real path, inside the host dev root (Git can open it here). */
  abs: string;
  /** Path relative to the host dev root, for display. */
  relativePath: string;
  name: string;
  branch: string | null;
  head: string | null;
  owner: string | null;
  task: string | null;
};

async function realInside(root: string, candidate: string): Promise<string | null> {
  try {
    const [realRoot, real] = await Promise.all([fs.realpath(root), fs.realpath(candidate)]);
    if (real === realRoot || !real.startsWith(realRoot + path.sep)) return null;
    return real;
  } catch {
    return null;
  }
}

/**
 * Usable linked worktrees of one tracked repository. Skips the main
 * worktree, bare/locked/prunable records, anything outside `hostRoot`, and
 * any path listed in `excludeRealPaths` (e.g. a worktree tracked on its own).
 */
export async function discoverWorktrees(options: {
  parent: { id: string; name: string };
  parentAbs: string;
  hostRoot: string | null;
  git: GitRunner;
  excludeRealPaths?: ReadonlySet<string>;
}): Promise<DiscoveredWorktree[]> {
  const { parent, parentAbs, hostRoot, git } = options;
  if (!hostRoot) return [];
  const listed = await git(parentAbs, ["worktree", "list", "--porcelain"]);
  if (listed.code !== 0) return [];
  const records = parseWorktreePorcelain(listed.stdout);
  const parentReal = await fs.realpath(parentAbs).catch(() => parentAbs);
  const repoDirName = path.basename(parentReal);
  const found: DiscoveredWorktree[] = [];
  const seen = new Set<string>();
  // The first record is always the main worktree.
  for (const record of records.slice(1)) {
    if (record.bare || record.locked || record.prunable) continue;
    if (!path.isAbsolute(record.path)) continue;
    const real = await realInside(hostRoot, record.path);
    if (!real || real === parentReal || seen.has(real) || options.excludeRealPaths?.has(real)) continue;
    seen.add(real);
    const dirName = path.basename(real);
    const { owner, task } = worktreeOwnership(record.branch, dirName, repoDirName);
    const realRoot = await fs.realpath(hostRoot);
    found.push({
      id: worktreeId(parent.id, real),
      parentId: parent.id,
      abs: real,
      relativePath: path.relative(realRoot, real).split(path.sep).join("/"),
      name: `${parent.name} · ${owner ?? dirName}`,
      branch: record.branch,
      head: record.head,
      owner,
      task,
    });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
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
