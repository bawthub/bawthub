import fs from "node:fs";
import path from "node:path";

/**
 * TASK-3922: whether `start` sits in a linked git worktree, whose `.git` is a
 * file; a clone's is a directory and an image has none. A preview server
 * started there shares the live app's event stream, so what it merely observes
 * (health, the service inventory) must not go out as the deployment's own.
 */
export function inGitWorktree(start: string): boolean {
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    const git = fs.statSync(path.join(dir, ".git"), { throwIfNoEntry: false });
    if (git) return git.isFile();
    if (path.dirname(dir) === dir) return false;
  }
}

export const WORKSPACE_SERVER = inGitWorktree(import.meta.dirname ?? __dirname);
