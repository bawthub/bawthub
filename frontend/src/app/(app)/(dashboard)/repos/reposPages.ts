import type { TrackedRepoWithSummary } from "./api";

/** `/repos?mode=files&…` → `/repos/files?…`, dropping only `mode` (TASK-2168). */
export function filesRedirectTarget(search: string, hash: string): string {
  const params = new URLSearchParams(search);
  params.delete("mode");
  const query = params.toString();
  return `/repos/files${query ? `?${query}` : ""}${hash}`;
}

/**
 * A tracked repo as one picker option (TASK-2168): its name, or for a linked
 * worktree its owner, task and branch with commits ahead, then the changed count.
 */
export function repoPickerLabel(repo: TrackedRepoWithSummary): string {
  const changed = repo.summary.changed ?? 0;
  if (repo.kind !== "worktree") return `${repo.name} · ${changed}`;
  const parts = [repo.owner ?? repo.path, repo.task, repo.summary.branch].filter(Boolean);
  const ahead = repo.summary.ahead ? ` ↑${repo.summary.ahead}` : "";
  return `↳ ${parts.join(" ")}${ahead} · ${changed}`;
}

/**
 * The open picker's full second line (TASK-2168): the label is truncated in a
 * compact trigger, so this spells out the path and every piece of metadata.
 */
export function repoPickerDetail(repo: TrackedRepoWithSummary): string {
  const changed = repo.summary.changed ?? 0;
  const parts: string[] = [repo.path];
  if (repo.kind === "worktree") {
    if (repo.owner) parts.push(repo.owner);
    if (repo.task) parts.push(repo.task);
  }
  if (repo.summary.branch) parts.push(repo.summary.branch);
  if (repo.summary.ahead) parts.push(`${repo.summary.ahead} ahead`);
  parts.push(`${changed} changed`);
  return parts.join(" · ");
}
