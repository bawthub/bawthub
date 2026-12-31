import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pathInside } from "./repoFileBoundary";

export const MAX_FILE_BYTES = 1_000_000;
export type WorktreeRead =
  | { kind: "text"; text: string; truncated: boolean }
  | { kind: "binary" }
  | { kind: "missing" }
  | { kind: "refused" }
  | { kind: "unsupported" };

/** Whether the file at this real path (no symlinks left in it) may be read. */
export type MayRead = (root: string, real: string) => Promise<boolean>;

/**
 * Bounded regular-file read. Never follows a final symlink or opens a FIFO
 * blocking. `root` is a real path (no symlinks in it), so one put in its place
 * later leads outside it. Where the file is comes from the open file itself:
 * whoever swaps folders underneath can't show one outside `root`, or one
 * `mayRead` didn't allow.
 */
export async function readWorktreeFile(root: string, file: string, mayRead?: MayRead | null): Promise<WorktreeRead> {
  try {
    const handle = await fs.open(path.resolve(root, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const real = await fs.readlink(`/proc/self/fd/${handle.fd}`);
      const opened = await handle.stat();
      if (!opened.isFile() || !pathInside(root, real)) return { kind: "unsupported" };
      // Deleted since it was opened: Linux then gives its old path with a note added.
      if (opened.nlink === 0) return { kind: "missing" };
      if (mayRead && !await mayRead(root, real)) return { kind: "refused" };
      const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      const content = buffer.subarray(0, size);
      if (content.includes(0)) return { kind: "binary" };
      return {
        kind: "text",
        text: content.subarray(0, MAX_FILE_BYTES).toString("utf8"),
        truncated: size > MAX_FILE_BYTES,
      };
    } finally {
      await handle.close();
    }
  } catch (error) {
    return { kind: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unsupported" };
  }
}
