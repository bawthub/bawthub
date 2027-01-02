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

export type RegularFileRead =
  | { kind: "bytes"; bytes: Buffer; truncated: boolean }
  | { kind: "missing" }
  | { kind: "refused" }
  | { kind: "unsupported" };

/**
 * Bounded regular-file read. Never follows a final symlink or opens a FIFO
 * blocking. `root` is a real path (no symlinks in it), so one put in its place
 * later leads outside it. Where the file is comes from the open file itself:
 * whoever swaps folders underneath can't show one outside `root`, or one
 * `mayRead` didn't allow.
 */
export async function readRegularFile(root: string, file: string, maxBytes: number, mayRead?: MayRead | null): Promise<RegularFileRead> {
  try {
    const handle = await fs.open(path.resolve(root, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const real = await fs.readlink(`/proc/self/fd/${handle.fd}`);
      const opened = await handle.stat();
      if (!opened.isFile() || !pathInside(root, real)) return { kind: "unsupported" };
      // Deleted since it was opened: Linux then gives its old path with a note added.
      if (opened.nlink === 0) return { kind: "missing" };
      if (mayRead && !await mayRead(root, real)) return { kind: "refused" };
      const buffer = Buffer.alloc(maxBytes + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      return { kind: "bytes", bytes: buffer.subarray(0, Math.min(size, maxBytes)), truncated: size > maxBytes };
    } finally {
      await handle.close();
    }
  } catch (error) {
    return { kind: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unsupported" };
  }
}

/** A file to show: its text, or why there is none. */
export async function readWorktreeFile(root: string, file: string, mayRead?: MayRead | null): Promise<WorktreeRead> {
  const read = await readRegularFile(root, file, MAX_FILE_BYTES, mayRead);
  if (read.kind !== "bytes") return read;
  if (read.bytes.includes(0)) return { kind: "binary" };
  return { kind: "text", text: read.bytes.toString("utf8"), truncated: read.truncated };
}
