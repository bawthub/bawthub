import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { realPathInside } from "./repoFileBoundary";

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
 * blocking. `mayRead` is asked about the file that was opened, so a folder
 * swapped underneath can't show a file it didn't allow.
 */
export async function readWorktreeFile(root: string, file: string, mayRead?: MayRead | null): Promise<WorktreeRead> {
  const candidate = path.resolve(root, file);
  try {
    const realFile = await realPathInside(root, candidate);
    if (!realFile) {
      // Keep missing distinguishable from a symlink escape for current-file views.
      await fs.lstat(candidate);
      return { kind: "unsupported" };
    }
    const before = await fs.lstat(candidate);
    if (before.isSymbolicLink() || !before.isFile()) return { kind: "unsupported" };
    const handle = await fs.open(candidate, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = await handle.stat();
      const real = await realPathInside(root, candidate);
      if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev
        || !real) return { kind: "unsupported" };
      if (mayRead) {
        const named = await fs.lstat(real);
        if (named.ino !== opened.ino || named.dev !== opened.dev) return { kind: "unsupported" };
        if (!await mayRead(await fs.realpath(root), real)) return { kind: "refused" };
      }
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
