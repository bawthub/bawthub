import path from "node:path";

/**
 * Where the agent bridge and house images mount the repos volume, as bots name
 * it in their edits. The product's own path, so every install knows it.
 */
const BOT_WORKSPACE_ROOTS = ["/home/bridge/dev", "~/dev"];

/** Deployment mount aliases shared by workspace identity and commit evidence. */
export function workspaceCaptureRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = [env.REPOS_ROOT?.trim() || "/repos", env.REPOS_HOST_ROOT, ...BOT_WORKSPACE_ROOTS,
    ...(env.CHANGED_FILES_CAPTURE_ROOTS?.split(":") ?? [])];
  return [...new Set(roots
    .map((root) => root?.trim() ?? "")
    .filter(Boolean)
    .map((root) => root.replace(/\/+$/, "") || "/"))];
}

/** TASK-1275 S1: one repository identity, with isolated workspaces nested below it. */
export type WorkspaceRecord = {
  id: string;
  repoId: string;
  ownerBotId: string;
  path: string | null;
  branch: string | null;
  baseSha: string | null;
  headSha: string | null;
  activeTaskId: string | null;
  state: string;
};
export type WorkspaceRepo = { id: string; name: string; path: string };
export type WorkspaceIdentity = {
  repoId: string;
  workspaceId: string;
  kind: "canonical" | "isolated";
  relativePath: string;
  state: "READY";
  ownerBotId: string | null;
};

/** A virtual identity means inline work never needs a row or a lease. */
export function canonicalWorkspaceId(repoId: string): string {
  return `canonical:${repoId}`;
}

/** Git paths are POSIX across both mount aliases, even on a different host. */
export function validRepoRelativePath(value: string): boolean {
  return value.length > 0 && value !== "." && !value.startsWith("/")
    && !value.includes("\\") && !value.includes("\0")
    && value.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part !== ".git");
}

function bindRoot(root: string, relative: string, rawPath: string): string | null {
  if (!validRepoRelativePath(relative) || !root || root.includes("\0")) return null;
  const prefix = path.posix.join(root.replace(/\/$/, ""), relative).replace(/\/$/, "") + "/";
  if (!rawPath.startsWith(prefix)) return null;
  const child = rawPath.slice(prefix.length);
  return validRepoRelativePath(child) ? child : null;
}

/**
 * Resolve only exact registered roots. The caller supplies mount aliases from
 * runtime configuration, not checkout labels, directory basenames or a guessed
 * Git remote. Unavailable reservations never authorize an isolated capture.
 */
export function resolveWorkspaceIdentity(
  rawPath: string,
  repositories: WorkspaceRepo[],
  workspaces: WorkspaceRecord[],
  mountRoots: string[],
  ownerBotId?: string,
): WorkspaceIdentity | null {
  if ((!rawPath.startsWith("/") && !rawPath.startsWith("~/"))
      || rawPath.includes("\0") || rawPath.split("/").some((part) => part === ".." || part === ".git")) {
    return null;
  }
  const candidates: WorkspaceIdentity[] = [];
  for (const repo of repositories) {
    // One in a bot's own folder is tracked by its whole path, the same everywhere.
    const own = path.posix.isAbsolute(repo.path);
    for (const root of own ? [path.posix.dirname(repo.path)] : mountRoots) {
      const relativePath = bindRoot(root, own ? path.posix.basename(repo.path) : repo.path, rawPath);
      if (relativePath !== null) {
        candidates.push({ repoId: repo.id, workspaceId: canonicalWorkspaceId(repo.id),
          kind: "canonical", relativePath, state: "READY", ownerBotId: null });
      }
    }
  }
  for (const workspace of workspaces) {
    if (!workspace.path || !repositories.some((repo) => repo.id === workspace.repoId)) continue;
    for (const root of mountRoots) {
      const relativePath = bindRoot(root, workspace.path, rawPath);
      if (relativePath === null) continue;
      // A parked/unavailable checkout, or another bot's checkout, must never
      // fall through to the canonical identity when paths happen to nest.
      if (workspace.state !== "READY" || (ownerBotId && workspace.ownerBotId !== ownerBotId)) return null;
      candidates.push({ repoId: workspace.repoId, workspaceId: workspace.id,
        kind: "isolated", relativePath, state: "READY", ownerBotId: workspace.ownerBotId });
    }
  }
  // Duplicate aliases of one physical root are okay; competing identities are not.
  const distinct = [...new Map(candidates.map((item) => [
    `${item.repoId}:${item.workspaceId}:${item.relativePath}`, item,
  ])).values()];
  return distinct.length === 1 ? distinct[0] : null;
}
