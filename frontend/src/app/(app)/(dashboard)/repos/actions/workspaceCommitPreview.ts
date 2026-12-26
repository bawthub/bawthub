import type { ChangedFilesSummary } from "@/app/chat/changedFiles/types";
import type { WorkspaceFile } from "@/lib/repoWorkspace";

/** Display adapter only: repository scope is not a fabricated chat turn. */
export function workspaceCommitSummary(files: WorkspaceFile[]): ChangedFilesSummary {
  return {
    turn_id: "",
    files: files.map((file) => ({
      turn_id: "",
      repo_key: file.repoId,
      repo_label: file.repoName,
      path: file.path,
      old_path: file.origPath,
      change_kind: file.status,
      additions: file.added,
      deletions: file.deleted,
      binary: false,
      truncated: false,
      has_content: false,
      in_repo: true,
    })),
    total_files: files.length,
    total_additions: files.reduce((sum, file) => sum + (file.added ?? 0), 0),
    total_deletions: files.reduce((sum, file) => sum + (file.deleted ?? 0), 0),
  };
}
