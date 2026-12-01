import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { prisma } from "../lib/prisma";
import { mapLimit } from "../lib/mapLimit";
import { porcelainPaths } from "../lib/gitPorcelain";
import { repoAbsPath, repoWorktrees, runGit } from "./repos";

/** Parallel `git status` runs for the cheap fingerprint. */
const FINGERPRINT_CONCURRENCY = 12;

export type WorkspaceCheapFingerprint = { fingerprint: string; trees: number; generatedAt: string };

/**
 * Changes whenever a tree is added/removed, a branch/HEAD/ahead-behind moves,
 * an entry changes state, or a dirty file's size or mtime changes (so further
 * edits to an already-modified file still count). No diffs are read.
 */
async function treeFingerprint(abs: string): Promise<string> {
  const status = await runGit(abs, ["status", "--porcelain=v2", "--branch", "--no-renames", "--untracked-files=all"]);
  if (status.code !== 0) return `${abs}\0error`;
  const stats = await Promise.all(porcelainPaths(status.stdout).map(async (file) => {
    const stat = await fs.lstat(path.join(abs, file)).catch(() => null);
    return stat ? `${file}\0${stat.size}\0${stat.mtimeMs}` : `${file}\0gone`;
  }));
  return `${abs}\0${status.stdout}\0${stats.join("\0")}`;
}

let inFlight: Promise<WorkspaceCheapFingerprint> | null = null;

/** One fingerprint scan at a time; concurrent pollers share it. */
export function workspaceCheapFingerprint(): Promise<WorkspaceCheapFingerprint> {
  return inFlight ??= computeFingerprint().finally(() => {
    inFlight = null;
  });
}

/**
 * Every tracked tree's absolute path, worktrees included. A tracked repo whose
 * path is gone appears as `<id>\0missing` so its loss still moves the fingerprint.
 */
export async function listWorkspaceTrees(): Promise<string[]> {
  const tracked = await prisma.trackedRepo.findMany({ orderBy: { createdAt: "asc" } });
  const trees: string[] = [];
  for (const repo of tracked) {
    const found = await repoAbsPath(repo.id);
    if (!found) {
      trees.push(`${repo.id}\0missing`);
      continue;
    }
    trees.push(found.abs);
    const worktrees = await repoWorktrees(repo, found.abs).catch(() => []);
    trees.push(...worktrees.map((worktree) => worktree.abs));
  }
  return trees;
}

async function computeFingerprint(): Promise<WorkspaceCheapFingerprint> {
  const trees = await listWorkspaceTrees();
  const parts = await mapLimit(trees, FINGERPRINT_CONCURRENCY, (tree) =>
    tree.includes("\0") ? Promise.resolve(tree) : treeFingerprint(tree).catch(() => `${tree}\0error`));
  const fingerprint = createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 32);
  return { fingerprint, trees: trees.length, generatedAt: new Date().toISOString() };
}
