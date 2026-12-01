import { snapshotKey } from "./reconciliation";
import type { ChangedFileEntry } from "./types";

/** Include earlier captures of selected paths, never edits captured after the click. */
export function decisionTargets(files: ChangedFileEntry[], history: ChangedFileEntry[], ignored: boolean) {
  const targets = new Map(files.map((file) => [snapshotKey(file), file]));
  if (ignored) {
    for (const file of files) {
      const index = history.findIndex((entry) => snapshotKey(entry) === snapshotKey(file));
      for (const earlier of history.slice(0, Math.max(0, index))) {
        const a = file.commit_evidence;
        const b = earlier.commit_evidence;
        const samePath = a?.repo_id && a.repo_path && b?.repo_id && b.repo_path
          ? a.repo_id === b.repo_id && a.repo_path === b.repo_path
          : file.repo_key === earlier.repo_key && file.path === earlier.path;
        if (samePath) targets.set(snapshotKey(earlier), earlier);
      }
    }
  }
  return [...targets.values()];
}
