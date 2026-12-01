import type { ChangedFilesSummary } from "../changedFiles/types";

const CHANGED_FILES_GAP_PX = 8;
const CHANGED_FILES_HEADER_PX = 32;
const CHANGED_FILES_REPO_HEADER_PX = 28;
const CHANGED_FILE_ROW_PX = 28;

interface TerminalAssistantRowEstimateInput {
  heuristicHeight: number;
  streamedHeight: number;
  changedFiles?: ChangedFilesSummary;
}

function changedFilesRepoCount(changedFiles: ChangedFilesSummary): number {
  return new Set(changedFiles.files.map((file) => file.repo_key)).size;
}

/**
 * Estimate the committed assistant row from the exact height rendered live,
 * then add only terminal-only chrome. The streamed height reported by
 * StreamingHeightLock is the natural content height, not its temporary
 * high-water min-height, so it is safe to preserve here.
 *
 * Starting changed-file commits from the text heuristic made long server-
 * originated turns collapse at completion before measureElement restored the
 * real height. That moved the preceding inter-bot prompt and looked like the
 * prompt had been inserted twice. Keeping the measured body height makes the
 * live → committed geometry monotonic.
 */
export function estimateTerminalAssistantRowHeight({
  heuristicHeight,
  streamedHeight,
  changedFiles,
}: TerminalAssistantRowEstimateInput): number {
  const contentHeight = Math.max(heuristicHeight, streamedHeight);
  if (!changedFiles?.files.length) return contentHeight;

  return contentHeight
    + CHANGED_FILES_GAP_PX
    + CHANGED_FILES_HEADER_PX
    + changedFilesRepoCount(changedFiles) * CHANGED_FILES_REPO_HEADER_PX
    + changedFiles.files.length * CHANGED_FILE_ROW_PX;
}
