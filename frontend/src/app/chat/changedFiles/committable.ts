/**
 * Committable vs scratch classification for changed files.
 *
 * The bridge tags each captured file with `in_repo` (inside a git repository at
 * capture time). Scratch files (`in_repo === false`, e.g. /tmp helper scripts)
 * can never be committed, so they are excluded from commit prompts and never
 * light up commit buttons on their own. Unknown (`null`/`undefined`, legacy
 * rows) is treated as committable so old data keeps its previous behavior.
 */
import type { ChangedFileEntry } from "./types";

export function isCommittableFile(entry: ChangedFileEntry): boolean {
  // Metadata-only secret rows (e.g. an ignored .env) stay listed by name but
  // never enter a commit scope or prompt.
  return entry.in_repo !== false && entry.sensitive !== true;
}

export function splitCommittableFiles(files: ChangedFileEntry[]): {
  committable: ChangedFileEntry[];
  scratch: ChangedFileEntry[];
} {
  const committable: ChangedFileEntry[] = [];
  const scratch: ChangedFileEntry[] = [];
  for (const file of files) {
    (isCommittableFile(file) ? committable : scratch).push(file);
  }
  return { committable, scratch };
}
