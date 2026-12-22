/**
 * Opens a linked checkout whose `.git` file names a path this server can't see
 * (a bot's container mounts the same folder elsewhere). Discovery registers the
 * checkout's Git directory as visible here; every Git call then names it
 * explicitly instead of following that file (TASK-3722).
 */
const gitDirs = new Map<string, string>();

export function registerCheckout(abs: string, gitDir: string): void {
  gitDirs.set(abs, gitDir);
}

/** Leading Git arguments for a command run in `cwd`; none for an ordinary checkout. */
export function checkoutArgs(cwd: string): string[] {
  const gitDir = gitDirs.get(cwd);
  return gitDir ? [`--git-dir=${gitDir}`, `--work-tree=${cwd}`] : [];
}
