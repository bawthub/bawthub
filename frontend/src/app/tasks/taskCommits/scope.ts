/**
 * TASK-1599: split a task's linked-turn files into what the popup shows
 * outside the task's own commits. Pure; no React, no fetch.
 *
 * - committed in one of this task's commits → dropped (the commit list has it)
 * - pending, or no commit proof and no task commit has the path → "Uncommitted"
 * - committed in another commit            → "Also edited", keyed for its TaskTag
 * - no commit proof, but a task commit touched the same repo path → dropped
 * - outside Git or ignored → "Also edited"
 */
import type { TaskChangedFileEntry, TaskConversationContext } from "@/app/tasks/taskContext/api";
import type { TaskCommitsRepo } from "./api";

export type AlsoEditedReason = "other_commit" | "not_in_commit" | "outside_repo" | "ignored";

export type AlsoEditedFile = {
  file: TaskChangedFileEntry;
  reason: AlsoEditedReason;
  /** `repoId:hash` of the commit that holds this edit, for `other_commit`. */
  foreignKey: string | null;
};

export type TaskTurnFileScope = {
  uncommitted: TaskChangedFileEntry[];
  alsoEdited: AlsoEditedFile[];
  /** Distinct `repoId:hash` keys to resolve into task references. */
  foreignKeys: string[];
};

export function foreignCommitKey(repoId: string, hash: string): string {
  return `${repoId}:${hash}`;
}

function newestPerPath<T>(items: readonly T[], file: (item: T) => TaskChangedFileEntry): T[] {
  const byPath = new Map<string, T>();
  for (const item of items) {
    const entry = file(item);
    const key = `${entry.repo_key}\u0000${entry.path}`;
    const previous = byPath.get(key);
    // Later turns win; created_at breaks ties between out-of-order turns.
    if (!previous || (file(previous).created_at ?? "") <= (entry.created_at ?? "")) byPath.set(key, item);
  }
  return [...byPath.values()];
}

export function classifyTaskTurnFiles(
  context: TaskConversationContext | undefined,
  repos: readonly TaskCommitsRepo[],
): TaskTurnFileScope {
  const taskCommits = new Set<string>();
  const taskPaths = new Set<string>();
  for (const repo of repos) {
    for (const commit of repo.commits) taskCommits.add(foreignCommitKey(repo.repoId, commit.hash));
    for (const file of repo.files) {
      taskPaths.add(`${repo.repoId}\u0000${file.path}`);
      if (file.oldPath) taskPaths.add(`${repo.repoId}\u0000${file.oldPath}`);
    }
  }

  const uncommitted: TaskChangedFileEntry[] = [];
  const alsoEdited: AlsoEditedFile[] = [];
  for (const session of context?.sessions ?? []) {
    for (const turn of session.turns) {
      for (const file of turn.changedFiles?.files ?? []) {
        const evidence = file.commit_evidence;
        const repoId = evidence?.repo_id;
        if (file.ignored) {
          alsoEdited.push({ file, reason: "ignored", foreignKey: null });
        } else if (file.commit_state === "not_applicable" || file.in_repo === false) {
          alsoEdited.push({ file, reason: "outside_repo", foreignKey: null });
        } else if (file.commit_state === "committed" && repoId && evidence?.commit_hash) {
          const key = foreignCommitKey(repoId, evidence.commit_hash);
          if (!taskCommits.has(key)) alsoEdited.push({ file, reason: "other_commit", foreignKey: key });
        } else if (file.commit_state === "pending") {
          uncommitted.push(file);
        } else if (!(repoId && evidence?.repo_path && taskPaths.has(`${repoId}\u0000${evidence.repo_path}`))) {
          // Pending, or no commit proof yet (TASK-3602): this task's own turn
          // edited it, so it shows as the task's change, never hidden.
          uncommitted.push(file);
        }
      }
    }
  }

  const also = newestPerPath(alsoEdited, (item) => item.file);
  return {
    uncommitted: newestPerPath(uncommitted, (file) => file),
    alsoEdited: also,
    foreignKeys: [...new Set(also.flatMap((item) => item.foreignKey ? [item.foreignKey] : []))],
  };
}
