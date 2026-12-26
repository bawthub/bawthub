import type { TrackedRepoWithSummary } from "../api";
import { normalizeRequestedFile, resolveRequestedRepo } from "../querySelection";
import { isWorkspaceLens, type RepoFileIdentity, type WorkspaceLens } from "@/lib/repoWorkspace";

export type WorkspaceQuery = {
  lens: WorkspaceLens;
  repo: string | null;
  bot: string | null;
  turn: string | null;
  task: string | null;
  file: string | null;
  staged: boolean | null;
};

export function parseWorkspaceQuery(searchParams: URLSearchParams): WorkspaceQuery {
  const rawView = searchParams.get("view")?.trim();
  const repo = searchParams.get("repo")?.trim() || null;
  const file = searchParams.get("file")?.trim() || null;
  const legacyRepoView = !rawView && Boolean(repo || file);
  return {
    lens: isWorkspaceLens(rawView) ? rawView : legacyRepoView ? "repo" : "all",
    repo,
    bot: searchParams.get("bot")?.trim() || null,
    turn: searchParams.get("turn")?.trim() || null,
    task: searchParams.get("task")?.trim() || null,
    file,
    staged: searchParams.has("staged")
      ? ["1", "true"].includes(searchParams.get("staged")?.toLowerCase() ?? "")
      : null,
  };
}

export function serializeWorkspaceQuery(query: WorkspaceQuery): string {
  const params = new URLSearchParams();
  params.set("view", query.lens);
  if (query.repo) params.set("repo", query.repo);
  if (query.bot) params.set("bot", query.bot);
  if (query.turn) params.set("turn", query.turn);
  if (query.task) params.set("task", query.task);
  if (query.file) params.set("file", query.file);
  if (query.staged != null) params.set("staged", query.staged ? "1" : "0");
  return `/repos?${params.toString()}`;
}

export function resolveWorkspaceFileQuery(
  query: WorkspaceQuery,
  repos: TrackedRepoWithSummary[],
  identities: RepoFileIdentity[],
): RepoFileIdentity | null {
  if (!query.file) return null;
  const requestedRepo = resolveRequestedRepo(repos, query.repo);
  const candidateRepos = requestedRepo ? [requestedRepo] : repos;
  for (const repo of candidateRepos) {
    const path = normalizeRequestedFile(query.file, repo);
    if (!path) continue;
    const exact = identities.find((identity) =>
      identity.repoId === repo.id &&
      identity.path === path &&
      (query.staged == null || identity.staged === query.staged)
    );
    if (exact) return exact;
  }
  return null;
}

export function queryForSelection(
  current: WorkspaceQuery,
  selection: RepoFileIdentity,
): WorkspaceQuery {
  return {
    ...current,
    repo: selection.repoId,
    file: selection.path,
    staged: selection.staged,
  };
}
