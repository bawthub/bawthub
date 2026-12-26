/** Internal-only Git evidence service. Paths resolve only through tracked repos. */
import { Hono } from "hono";
import path from "node:path";
import { prisma } from "../lib/prisma";
import { repoAbsPath } from "../lib/repoGit";
import { verifySnapshots, type EvidenceRepo, type SnapshotEvidenceInput } from "../lib/changedFileCommitEvidence";
import { workspaceCaptureRoots } from "../lib/managedWorkspaceIdentity";

export const changedFileEvidenceRoutes = new Hono();
changedFileEvidenceRoutes.post("/internal/changed-files/commit-evidence", async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || !Array.isArray(body.files) || body.files.length > 200
    || body.files.some((file: SnapshotEvidenceInput) => !file || typeof file.id !== "string"
      || typeof file.path !== "string" || typeof file.created_at !== "string"
      || typeof file.change_kind !== "string"
      || (file.old_path != null && typeof file.old_path !== "string"))) {
    return c.json({ detail: "Expected at most 200 snapshot descriptors" }, 400);
  }
  const tracked = await prisma.trackedRepo.findMany({ orderBy: { createdAt: "asc" } });
  const repos: EvidenceRepo[] = [];
  // Use the same configured mount aliases as workspace identity. Never infer
  // identity from repo_label or the final directory name.
  const roots = workspaceCaptureRoots();
  for (const repo of tracked) {
    const found = await repoAbsPath(repo.id);
    if (!found) continue;
    // Task worktrees live in `.worktrees` beside the canonical checkouts.
    const worktreesAbs = path.posix.join(path.posix.dirname(found.abs), ".worktrees");
    repos.push({ id: repo.id, abs: found.abs,
      captureRoots: [found.abs, ...roots.map((root) => path.posix.join(root, repo.path))],
      worktreeName: repo.path, worktreesAbs,
      worktreeRoots: [worktreesAbs, ...roots.map((root) => path.posix.join(root, ".worktrees"))] });
  }
  return c.json({ evidence: await verifySnapshots(body.files, repos) });
});
