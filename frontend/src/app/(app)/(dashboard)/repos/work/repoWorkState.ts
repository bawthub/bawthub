/**
 * The Repos page's state on the client (TASK-3722): merges stream frames, and
 * derives the shapes the detailed workspace, pickers and links already use.
 */
import type { WorkRepo, WorkRow } from "@/lib/repoWork";
import type { RepoFileEntry, TrackedRepoWithSummary } from "../api";
import { botFileOwnership, provenBotIds } from "../workspace/botOwnership";
import {
  repoFileIdentityKey,
  type RepoWorkFrame,
  type WorkspaceFileAttribution,
  type WorkspaceProvenanceResponse,
  type WorkspaceStatusResponse,
  type WorkspaceTask,
  type WorkTreeFrame,
} from "@/lib/repoWorkspace";

export type RepoWork = {
  generatedAt: string;
  updating: boolean;
  ready: boolean;
  warnings: string[];
  repos: WorkRepo[];
  rows: WorkRow[];
  trees: WorkTreeFrame[];
  tasks: Record<string, WorkspaceTask>;
};

export function mergeWorkFrame(before: RepoWork | undefined, frame: RepoWorkFrame): RepoWork {
  const rows = new Map(before?.rows.map((row) => [row.id, row]));
  for (const row of frame.rows) rows.set(row.id, row);
  const trees = new Map(before?.trees.map((tree) => [tree.repo.id, tree]));
  for (const tree of frame.trees) trees.set(tree.repo.id, tree);
  return {
    generatedAt: frame.generatedAt,
    updating: frame.updating,
    ready: frame.ready,
    warnings: frame.warnings,
    repos: frame.repos,
    rows: frame.rowIds.flatMap((id) => rows.get(id) ?? []),
    trees: frame.treeIds.flatMap((id) => trees.get(id) ?? []),
    tasks: frame.tasks ?? before?.tasks ?? {},
  };
}

/** Files whose content moved since the last frame. */
export function savedAgain(before: RepoWork | undefined, changed: readonly WorkTreeFrame[]): Array<{ repoId: string; path: string; staged: boolean }> {
  if (!before) return [];
  const known = new Map(before.trees.map((tree) => [tree.repo.id, tree]));
  return changed.flatMap((tree) => {
    const versions = new Map(known.get(tree.repo.id)?.files.map((file) => [repoFileIdentityKey(file), file.version]));
    return tree.files.filter((file) => {
      const key = repoFileIdentityKey(file);
      return versions.has(key) && versions.get(key) !== file.version;
    });
  });
}

/** Tracked repositories and bots' copies in the shape links and pickers resolve against. */
export function trackedRepos(work: RepoWork | undefined): TrackedRepoWithSummary[] {
  if (!work) return [];
  const created = new Map(work.repos.map((repo) => [repo.id, repo.createdAt]));
  const trees = new Map(work.trees.map((tree) => [tree.repo.id, tree]));
  const summary = (tree: WorkTreeFrame | undefined) => ({
    branch: tree?.branch || undefined, upstream: tree?.upstream ?? null,
    ahead: tree?.ahead ?? 0, behind: tree?.behind ?? 0, changed: tree?.files.length ?? 0,
  });
  return [
    ...work.repos.map((repo): TrackedRepoWithSummary => ({
      id: repo.id, name: repo.name, path: repo.path, createdAt: repo.createdAt, kind: "repo",
      summary: { ...summary(trees.get(repo.id)), ...(repo.error ? { error: repo.error } : {}) },
    })),
    ...work.trees.filter((tree) => tree.kind === "worktree").map((tree): TrackedRepoWithSummary => ({
      id: tree.repo.id, name: tree.repo.name, path: tree.repo.path, createdAt: created.get(tree.parentId ?? "") ?? "",
      kind: "worktree", parentId: tree.parentId ?? undefined, summary: summary(tree),
    })),
  ];
}

/**
 * A file in a bot's copy can go into a commit request only when every changed
 * line in it is proven to be one bot's. Everything else there is view, review
 * or find-owner only.
 */
export function requestable(attribution: WorkspaceFileAttribution | undefined): boolean {
  const bots = provenBotIds(attribution);
  return bots.length === 1 && botFileOwnership(attribution, bots[0]) === "owned";
}

/** Changes whenever any listed file does: names the exact state a request was made about. */
export function filesFingerprint(files: ReadonlyArray<Pick<RepoFileEntry, "path" | "staged" | "version" | "status"> & { repoId: string }>): string {
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (const file of files) {
    const text = `${file.repoId}\0${file.staged ? 1 : 0}\0${file.path}\0${file.status}\0${file.version ?? ""}\n`;
    for (let index = 0; index < text.length; index += 1) {
      a = Math.imul(a ^ text.charCodeAt(index), 0x01000193);
      b = Math.imul(b ^ text.charCodeAt(index), 0x5bd1e995);
    }
  }
  return `${(a >>> 0).toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}`;
}

/** The inputs `buildWorkspaceModel` reads. `current` false (saved or dropped data) makes every file view-only. */
export function workspaceData(work: RepoWork, current: boolean): {
  status: WorkspaceStatusResponse;
  provenance: WorkspaceProvenanceResponse;
} {
  const attributions = work.trees.flatMap((tree) => tree.attributions);
  const byKey = new Map(attributions.map((item) => [repoFileIdentityKey(item), item]));
  const repos = work.trees.map((tree) => ({
    ...tree,
    files: tree.files.map((file) => ({
      ...file,
      copyBranch: tree.kind === "worktree" ? tree.branch : null,
      readOnly: !current || tree.stale || Boolean(file.readOnly) && !requestable(byKey.get(repoFileIdentityKey(file))),
    })),
  }));
  const fingerprint = filesFingerprint(repos.flatMap((repo) => repo.files));
  const turns = new Map(work.trees.flatMap((tree) => tree.turns).map((turn) => [turn.turnId, turn]));
  return {
    status: {
      fingerprint, generatedAt: work.generatedAt, repos,
      totalFiles: repos.reduce((sum, repo) => sum + repo.files.length, 0),
      truncated: false, warnings: work.warnings,
    },
    provenance: {
      generatedAt: work.generatedAt, statusFingerprint: fingerprint, files: attributions,
      turns: [...turns.values()], tasks: work.tasks, warnings: [], truncated: false,
    },
  };
}
