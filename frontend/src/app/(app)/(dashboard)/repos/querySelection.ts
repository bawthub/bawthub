import type { RepoFileEntry, TrackedRepoWithSummary } from "./api";

export type RepoQuerySelection = {
  repo: string | null;
  file: string | null;
};

export function parseRepoQuery(searchParams: URLSearchParams): RepoQuerySelection {
  return {
    repo: searchParams.get("repo")?.trim() || null,
    file: searchParams.get("file")?.trim() || null,
  };
}

function normalized(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase();
}

function basename(value: string): string {
  return normalized(value).split("/").filter(Boolean).at(-1) ?? "";
}

export function resolveRequestedRepo(
  repos: TrackedRepoWithSummary[],
  requested: string | null,
): TrackedRepoWithSummary | null {
  if (!requested) return null;
  const needle = normalized(requested);
  return repos.find((repo) =>
    repo.id === requested ||
    normalized(repo.name) === needle ||
    normalized(repo.path) === needle ||
    basename(repo.path) === needle
  ) ?? null;
}

export function normalizeRequestedFile(
  requested: string | null,
  repo: Pick<TrackedRepoWithSummary, "name" | "path">,
): string | null {
  if (!requested) return null;
  const normalizedPath = requested.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  const absolute = normalizedPath.startsWith("/") || normalizedPath.startsWith("~/") || /^[A-Za-z]:\//.test(normalizedPath);
  if (!absolute) return normalizedPath.replace(/^\.\//, "").replace(/^\/+/, "");

  const parts = normalizedPath.split("/").filter(Boolean);
  const candidates = [repo.name, repo.path, basename(repo.path)]
    .map(normalized)
    .filter(Boolean);
  let bestIndex = -1;
  let bestLength = 0;

  for (const candidate of candidates) {
    const segments = candidate.split("/");
    for (let index = 0; index <= parts.length - segments.length; index += 1) {
      const match = segments.every(
        (segment, offset) => parts[index + offset]?.toLowerCase() === segment,
      );
      if (match && segments.length > bestLength) {
        bestIndex = index + segments.length;
        bestLength = segments.length;
      }
    }
  }

  if (bestIndex < 0 || bestIndex >= parts.length) return null;
  return parts.slice(bestIndex).join("/");
}

export function resolveRequestedFile(
  files: RepoFileEntry[],
  requested: string | null,
  repo: Pick<TrackedRepoWithSummary, "name" | "path">,
): RepoFileEntry | null {
  const path = normalizeRequestedFile(requested, repo);
  if (!path) return null;
  return files.find((file) => file.path === path) ?? null;
}
