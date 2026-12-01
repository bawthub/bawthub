import type { ResolvedMainMenuEntry, ResolvedMainMenuItem } from "./types";

export type TrackedRepoRef = { id: string; name: string };

/**
 * The Repos section's dropdown (TASK-2186): one row per tracked repo, built
 * live from the repo list rather than stored in the saved menu, so it never
 * names a repo or goes stale. Rows are added only to the section whose
 * destination is `repos` and only when it has no saved rows of its own.
 */
export function withTrackedRepoRows(items: ResolvedMainMenuEntry[], repos: readonly TrackedRepoRef[]): ResolvedMainMenuEntry[] {
  if (repos.length === 0) return items;
  return items.map((entry) => {
    if (entry.kind !== "LINK" || entry.destinationKey !== "repos" || entry.children.length > 0) return entry;
    const children: ResolvedMainMenuItem[] = repos.map((repo) => ({
      kind: "LINK",
      id: `tracked-repo:${repo.id}`,
      destinationKey: null,
      label: repo.name,
      description: "",
      icon: "lucide:FolderGit2",
      tone: entry.tone,
      href: `${entry.href}?repo=${encodeURIComponent(repo.id)}`,
      external: false,
      activePath: entry.activePath,
      matchExact: false,
      hidden: false,
      shortcutHref: `${entry.href}?repo=${encodeURIComponent(repo.id)}`,
      children: [],
    }));
    return { ...entry, children };
  });
}

/** A row whose href carries a query is current only when those params match too. */
export function hrefQueryMatches(href: string, search: string): boolean {
  const at = href.indexOf("?");
  if (at < 0) return true;
  const want = new URLSearchParams(href.slice(at + 1));
  const have = new URLSearchParams(search);
  for (const [key, value] of want) {
    if (have.get(key) !== value) return false;
  }
  return true;
}
