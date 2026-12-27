/**
 * TASK-1599: a task's own committed changes across tracked repos (read-only).
 * Lookup rules live in `server/lib/taskCommits.ts`.
 */
import { Hono, type Context } from "hono";
import type { ForeignCommit, TaskCommitsRepo, TaskCommitsResponse } from "@/lib/wire/tasks";
import { requestUserIsAdmin } from "../lib/identity/requestUser";
import { prisma } from "../lib/prisma";
import {
  allCommitsListed,
  COMMIT_HASH_PATTERN,
  commitTaskRef,
  loadCommitSet,
  loadTaskCommitFileContent,
  loadTaskCommits,
  parseTaskRef,
} from "../lib/taskCommits";
import { repoAbsPath } from "../lib/repoGit";

const MAX_FOREIGN = 50;
// Commits made a little before the task row (e.g. created after the fact) still count.
const SINCE_SLACK_MS = 24 * 60 * 60 * 1000;

async function taskSince(taskRef: string): Promise<string | null> {
  const task = await prisma.agentTask.findUnique({ where: { shortId: taskRef }, select: { createdAt: true } });
  if (!task) return null;
  return new Date(task.createdAt.getTime() - SINCE_SLACK_MS).toISOString();
}

/**
 * Whether this person may read these commits (TASK-4321). An admin reads any.
 * Anyone else reads only what is on a branch or tag: Git also keeps commits
 * that were taken off every branch, such as a settings file added by mistake.
 */
async function mayReadCommits(c: Context, abs: string, hashes: string[]): Promise<boolean> {
  return requestUserIsAdmin(c) || allCommitsListed(abs, hashes);
}

/** The same answer for a commit that doesn't exist, so it can't be used to look for one. */
function refuseCommits(c: Context): Response {
  const error = "Only an admin can open these commits, because they're not on a branch or tag.";
  c.header("Cache-Control", "no-store");
  return c.json({ error, code: "admin_required", detail: error }, 403);
}

export const repoTaskCommitRoutes = new Hono();

repoTaskCommitRoutes.get("/api/repos/task-commits", async (c) => {
  const taskRef = parseTaskRef(c.req.query("task"));
  if (!taskRef) return c.json({ error: "task must look like TASK-123" }, 400);
  const foreign = c.req.queries("foreign") ?? [];
  if (foreign.length > MAX_FOREIGN || foreign.some((item) => !/^[A-Za-z0-9_-]+:[0-9a-f]{7,64}$/.test(item))) {
    return c.json({ error: `foreign must be at most ${MAX_FOREIGN} repoId:hash values` }, 400);
  }
  const since = await taskSince(taskRef);
  if (since === null) return c.json({ error: "task not found" }, 404);

  const tracked = await prisma.trackedRepo.findMany({ orderBy: { createdAt: "asc" } });
  const repos: TaskCommitsRepo[] = [];
  const errors: TaskCommitsResponse["errors"] = [];
  const absById = new Map<string, string>();
  await Promise.all(tracked.map(async (repo) => {
    const found = await repoAbsPath(repo.id);
    if (!found) return;
    absById.set(repo.id, found.abs);
    try {
      const result = await loadTaskCommits(found.abs, taskRef, { since });
      if (result && result.commits.length > 0) repos.push({ ...result, repoId: repo.id, repoName: repo.name });
    } catch {
      errors.push({ repoId: repo.id, repoName: repo.name, message: "Git history could not be read" });
    }
  }));
  repos.sort((a, b) => a.repoName.localeCompare(b.repoName));

  const foreignCommits: Record<string, ForeignCommit> = {};
  await Promise.all([...new Set(foreign)].map(async (item) => {
    const [repoId, hash] = item.split(":");
    const abs = absById.get(repoId);
    const resolved = abs && await mayReadCommits(c, abs, [hash]) ? await commitTaskRef(abs, hash) : null;
    if (resolved) foreignCommits[item] = resolved;
  }));

  return c.json({ task: taskRef, repos, errors, foreign: foreignCommits } satisfies TaskCommitsResponse);
});

repoTaskCommitRoutes.get("/api/repos/task-commits/diff", async (c) => {
  const taskRef = parseTaskRef(c.req.query("task"));
  const repoId = c.req.query("repo") ?? "";
  const file = c.req.query("file") ?? "";
  const commit = c.req.query("commit") ?? null;
  if (!taskRef) return c.json({ error: "task must look like TASK-123" }, 400);
  if (!repoId || !file || file.includes("\0")) return c.json({ error: "repo and file are required" }, 400);
  if (commit !== null && !/^[0-9a-f]{7,64}$/.test(commit)) return c.json({ error: "commit must be a hex hash" }, 400);
  const since = await taskSince(taskRef);
  if (since === null) return c.json({ error: "task not found" }, 404);
  const found = await repoAbsPath(repoId);
  if (!found) return c.json({ error: "repo not found" }, 404);
  try {
    const result = await loadTaskCommits(found.abs, taskRef, { since });
    // Only a path this task's commits touched can be read, never an arbitrary one.
    const entry = result?.files.find((item) => item.path === file);
    if (!entry) return c.json({ error: "file is not part of this task's commits" }, 404);
    return c.json(await loadTaskCommitFileContent(found.abs, entry, commit));
  } catch (error) {
    const message = error instanceof Error && error.message.startsWith("commit is not") ? error.message : "diff failed";
    return c.json({ error: message }, message === "diff failed" ? 500 : 404);
  }
});

const MAX_SET = 200;

function commitSet(raw: string | undefined): string[] | null {
  const hashes = (raw ?? "").split(",").filter(Boolean);
  return hashes.length && hashes.length <= MAX_SET && hashes.every((hash) => COMMIT_HASH_PATTERN.test(hash)) ? hashes : null;
}

/** The files a row on the Repos page has committed (TASK-3722). */
repoTaskCommitRoutes.get("/api/repos/commits", async (c) => {
  const hashes = commitSet(c.req.query("commits"));
  if (!hashes) return c.json({ error: `commits must be 1 to ${MAX_SET} hashes` }, 400);
  const found = await repoAbsPath(c.req.query("repo") ?? "");
  if (!found) return c.json({ error: "repo not found" }, 404);
  if (!await mayReadCommits(c, found.abs, hashes)) return refuseCommits(c);
  try {
    return c.json(await loadCommitSet(found.abs, hashes));
  } catch {
    return c.json({ error: "These commits could not be read" }, 404);
  }
});

/** One file across the commits in the set that touched it. */
repoTaskCommitRoutes.get("/api/repos/commits/diff", async (c) => {
  const hashes = commitSet(c.req.query("commits"));
  const file = c.req.query("file") ?? "";
  if (!hashes || !file || file.includes("\0")) return c.json({ error: "file and commits are required" }, 400);
  const found = await repoAbsPath(c.req.query("repo") ?? "");
  if (!found) return c.json({ error: "repo not found" }, 404);
  if (!await mayReadCommits(c, found.abs, hashes)) return refuseCommits(c);
  try {
    const entry = (await loadCommitSet(found.abs, hashes)).files.find((item) => item.path === file);
    return entry ? c.json(await loadTaskCommitFileContent(found.abs, entry)) : c.json({ error: "file is not part of these commits" }, 404);
  } catch {
    return c.json({ error: "diff failed" }, 500);
  }
});
