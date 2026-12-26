import { Prisma } from "@prisma/client";
import { Hono } from "hono";
import { prisma } from "../lib/prisma";
import { getBotInfo } from "../lib/botInfo";
import {
  canonicalWorkspaceId, resolveWorkspaceIdentity, workspaceCaptureRoots, type WorkspaceRecord,
  type WorkspaceRepo,
} from "../lib/managedWorkspaceIdentity";
import { repoAbsPath } from "../lib/repoGit";
import { BOT_SLUG_RE } from "../../src/lib/botSlug";

/** TASK-1275 S1: internal registry, not a second repository catalog. */
export const internalManagedWorkspaceRoutes = new Hono();

async function registeredRepos(): Promise<WorkspaceRepo[]> {
  const tracked = await prisma.trackedRepo.findMany({ orderBy: { createdAt: "asc" } });
  const valid: WorkspaceRepo[] = [];
  for (const repo of tracked) {
    if (await repoAbsPath(repo.id)) valid.push({ id: repo.id, name: repo.name, path: repo.path });
  }
  return valid;
}

internalManagedWorkspaceRoutes.get("/internal/repo-workspaces", async (c) => {
  const repos = await registeredRepos();
  const isolated = await prisma.managedWorkspace.findMany({ orderBy: { createdAt: "asc" } });
  const workspaces = repos.flatMap((repo) => [
    { id: canonicalWorkspaceId(repo.id), repoId: repo.id, kind: "canonical" as const,
      path: repo.path, state: "READY", ownerBotId: null, branch: null,
      baseSha: null, headSha: null, activeTaskId: null },
    ...isolated.filter((workspace: WorkspaceRecord) => workspace.repoId === repo.id).map((workspace: WorkspaceRecord) => ({
      ...workspace, kind: "isolated" as const,
    })),
  ]);
  const rawPath = c.req.query("path");
  const ownerBotId = c.req.query("botId");
  const captureRoots = workspaceCaptureRoots();
  const resolved = rawPath === undefined ? undefined : resolveWorkspaceIdentity(
    rawPath, repos, isolated as WorkspaceRecord[], captureRoots, ownerBotId,
  );
  return c.json({ schemaVersion: 1, repositories: repos, workspaces,
    captureRoots, ...(rawPath === undefined ? {} : { resolved }) });
});

/** Reservation only: never creates a worktree, enables writing or moves Git refs. */
internalManagedWorkspaceRoutes.post("/internal/repo-workspaces/reserve", async (c) => {
  const body = await c.req.json().catch(() => null);
  const repoId = body?.repoId;
  const ownerBotId = body?.ownerBotId;
  if (typeof repoId !== "string" || !repoId.trim() || typeof ownerBotId !== "string"
      || !BOT_SLUG_RE.test(ownerBotId)) {
    return c.json({ error: "repoId and a valid ownerBotId are required" }, 400);
  }
  const repo = await repoAbsPath(repoId);
  if (!repo) return c.json({ error: "tracked repository unavailable" }, 404);
  // Bot slugs are DB-owned, not caller-invented permanent workspace identities.
  try {
    if (!await getBotInfo(ownerBotId, { fresh: true, throwOnError: true })) {
      return c.json({ error: "workspace owner is not a configured bot" }, 422);
    }
  } catch {
    return c.json({ error: "bot directory unavailable" }, 503);
  }
  const where = { repoId_ownerBotId: { repoId, ownerBotId } };
  const workspace = await prisma.managedWorkspace.upsert({
    where,
    create: { repoId, ownerBotId },
    update: {},
  }).catch(async (error: unknown) => {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") throw error;
    // Another first reservation won the unique pair. Reuse only that identity.
    const existing = await prisma.managedWorkspace.findUnique({ where });
    if (!existing) throw error;
    return existing;
  });
  return c.json({ workspace, available: false });
});
