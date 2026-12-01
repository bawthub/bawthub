import { diffLines } from "diff";

export type DiffMetrics = {
  changedLines: number;
  snapshotLines: number;
};

export function measureDiff(oldText: string, newText: string): DiffMetrics {
  const changes = diffLines(oldText, newText);
  const changedLines = changes.reduce((total, change) => {
    if (!change.added && !change.removed) return total;
    return total + (change.count ?? 0);
  }, 0);

  return {
    changedLines,
    snapshotLines: oldText.split("\n").length + newText.split("\n").length,
  };
}
