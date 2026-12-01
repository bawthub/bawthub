/**
 * Pushes Repos-page changes instead of having every open page poll (TASK-2109).
 *
 * While at least one browser listens on GET /api/repos/workspace/events, one
 * watcher per process inotify-watches each tracked tree's Git metadata (HEAD,
 * index, refs) and the directories Git sees (tracked or untracked, never
 * ignored, so no node_modules). A change recomputes the cheap workspace
 * fingerprint and publishes it only when it moved. A slow reconcile re-arms
 * the watch set (new trees, new directories) and repairs a missed inotify
 * event; with nobody listening, nothing runs.
 */
import fs from "node:fs";
import path from "node:path";

export type WorkspaceFingerprintEvent = { fingerprint: string; trees: number; generatedAt: string };
export type Closer = { close(): void };

export type WatcherDeps = {
  listTrees(): Promise<string[]>;
  fingerprint(): Promise<WorkspaceFingerprintEvent>;
  /** The directories to watch for one tree; empty when it cannot be read. */
  watchDirs(tree: string): Promise<string[]>;
  /** `onChange` receives the changed entry's name when the platform reports it. */
  watch(dir: string, onChange: (name: string | null) => void): Closer | null;
  /**
   * The directories to start watching for an entry that just appeared in a
   * watched directory: the entry and its subdirectories when it is a directory
   * Git does not ignore, else none.
   */
  expand?(tree: string, entry: string): Promise<string[]>;
  reconcileMs?: number;
  debounceMs?: number;
  maxDirs?: number;
  log?: (message: string) => void;
};

/** Repairs only: inotify drives detection. */
export const WORKSPACE_RECONCILE_MS = 30_000;
const DEBOUNCE_MS = 300;
/** Well under the host's inotify budget; trees past it fall back to the reconcile. */
const MAX_WATCHED_DIRS = 20_000;

type Listener = (event: WorkspaceFingerprintEvent) => void;

export class WorkspaceWatcher {
  private readonly listeners = new Set<Listener>();
  private readonly watchers = new Map<string, { closer: Closer; tree: string }>();
  /** Entries seen by inotify since the last pass; drained (never dropped) by the next one. */
  private readonly pendingEntries = new Map<string, string>();
  private last: WorkspaceFingerprintEvent | null = null;
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private capped = false;

  constructor(private readonly deps: WatcherDeps) {}

  /** The latest published fingerprint, for a new subscriber's first frame. */
  current(): WorkspaceFingerprintEvent | null {
    return this.last;
  }

  get watchedDirs(): number {
    return this.watchers.size;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.start();
    return () => {
      if (!this.listeners.delete(listener)) return;
      if (this.listeners.size === 0) this.stop();
    };
  }

  private start(): void {
    this.reconcileTimer = setInterval(() => this.run(true), this.deps.reconcileMs ?? WORKSPACE_RECONCILE_MS);
    this.run(true);
  }

  private stop(): void {
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.reconcileTimer = this.debounceTimer = null;
    for (const watcher of this.watchers.values()) watcher.closer.close();
    this.watchers.clear();
    this.pendingEntries.clear();
    // A later subscriber starts from a fresh read, never a stale baseline.
    this.last = null;
  }

  /** A watched directory changed: one recompute per burst. */
  private changed(tree: string, dir: string, name: string | null): void {
    // A new directory (even an empty one that gets its first file later) is
    // armed on the next pass, not at the reconcile.
    if (name && this.deps.expand) this.pendingEntries.set(path.join(dir, name), tree);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.run(false);
    }, this.deps.debounceMs ?? DEBOUNCE_MS);
  }

  /** One pass at a time; a change during a pass runs one more after it. */
  private run(rearm: boolean): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.pass(rearm)
      .catch((error: unknown) => this.deps.log?.(`workspace watcher pass failed: ${String(error)}`))
      .finally(() => {
        this.running = null;
        if (this.again && this.listeners.size) {
          this.again = false;
          void this.run(false);
        }
      });
    return this.running;
  }

  private async pass(rearm: boolean): Promise<void> {
    if (!this.listeners.size) return;
    if (rearm) await this.rearm();
    // Arm new directories before reading, so a write that lands in one after
    // this read is still seen (one before it is in the read).
    await this.armNewEntries();
    const next = await this.deps.fingerprint();
    if (!this.listeners.size) return;
    if (this.last?.fingerprint === next.fingerprint) return;
    this.last = next;
    for (const listener of this.listeners) {
      try { listener(next); } catch { /* a closed stream unsubscribes itself */ }
    }
  }

  private add(dir: string, tree: string): void {
    if (this.watchers.has(dir)) return;
    const closer = this.deps.watch(dir, (name) => this.changed(tree, dir, name));
    if (closer) this.watchers.set(dir, { closer, tree });
  }

  private async armNewEntries(): Promise<void> {
    if (!this.deps.expand || !this.pendingEntries.size) return;
    const entries = [...this.pendingEntries];
    this.pendingEntries.clear();
    const limit = this.deps.maxDirs ?? MAX_WATCHED_DIRS;
    for (const [entry, tree] of entries) {
      if (this.watchers.has(entry)) continue;
      for (const dir of await this.deps.expand(tree, entry).catch(() => [])) {
        if (!this.listeners.size || this.watchers.size >= limit) return;
        this.add(dir, tree);
      }
    }
  }

  private async rearm(): Promise<void> {
    const wanted = new Map<string, string>();
    const limit = this.deps.maxDirs ?? MAX_WATCHED_DIRS;
    for (const tree of await this.deps.listTrees()) {
      if (tree.includes("\0")) continue;
      for (const dir of await this.deps.watchDirs(tree).catch(() => [])) {
        if (wanted.size >= limit) break;
        if (!wanted.has(dir)) wanted.set(dir, tree);
      }
    }
    if (!this.listeners.size) return;
    const trees = new Set(wanted.values());
    for (const [dir, watcher] of this.watchers) {
      // A directory Git doesn't list yet (new and still empty) stays armed
      // while it exists; a removed tree or directory is released.
      if (wanted.has(dir) || (trees.has(watcher.tree) && fs.existsSync(dir))) continue;
      watcher.closer.close();
      this.watchers.delete(dir);
    }
    for (const [dir, tree] of wanted) this.add(dir, tree);
    const capped = wanted.size >= limit;
    if (capped && !this.capped) this.deps.log?.(`workspace watcher capped at ${limit} directories; the rest rely on the reconcile`);
    this.capped = capped;
  }
}

/** Non-recursive inotify watch; null when the directory cannot be watched. */
export function watchDirectory(dir: string, onChange: (name: string | null) => void): Closer | null {
  try {
    const watcher = fs.watch(dir, { persistent: false }, (_event, name) => onChange(name ? String(name) : null));
    watcher.on("error", () => watcher.close());
    return watcher;
  } catch {
    return null;
  }
}

/**
 * Git metadata (worktree and common dir, refs/heads) plus the tree root and
 * every directory holding a file Git reports as tracked or untracked.
 */
export async function gitWatchDirs(
  tree: string,
  git: (cwd: string, args: string[]) => Promise<{ stdout: string; code: number | null }>,
): Promise<string[]> {
  const meta = await git(tree, ["rev-parse", "--absolute-git-dir", "--git-common-dir"]);
  if (meta.code !== 0) return [];
  const [gitDir, common] = meta.stdout.split("\n").map((line) => line.trim());
  const commonDir = path.resolve(tree, common || gitDir);
  const dirs = new Set([tree, gitDir, commonDir, path.join(commonDir, "refs", "heads")]);
  const files = await git(tree, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  if (files.code === 0) {
    for (const file of files.stdout.split("\0")) {
      // Every ancestor too: a new file may land in an intermediate directory.
      for (let parent = path.dirname(file); file && parent !== "."; parent = path.dirname(parent)) {
        const abs = path.join(tree, parent);
        if (dirs.has(abs)) break;
        dirs.add(abs);
      }
    }
  }
  return [...dirs];
}

/** Directories one new entry contributes; bounded so a dropped-in tree can't flood inotify. */
const MAX_EXPAND_DIRS = 2_000;
const CHECK_IGNORE_BATCH = 200;

/**
 * For an entry that just appeared under `tree`: the entry and its
 * subdirectories, level by level, minus anything Git ignores (so a fresh
 * `node_modules` is never walked). Files and vanished entries give none.
 */
export async function gitExpandDir(
  tree: string,
  entry: string,
  git: (cwd: string, args: string[]) => Promise<{ stdout: string; code: number | null }>,
): Promise<string[]> {
  const stat = await fs.promises.lstat(entry).catch(() => null);
  if (!stat?.isDirectory() || path.basename(entry) === ".git") return [];
  const result: string[] = [];
  let level = [entry];
  while (level.length && result.length < MAX_EXPAND_DIRS) {
    const kept: string[] = [];
    for (let i = 0; i < level.length; i += CHECK_IGNORE_BATCH) {
      const batch = level.slice(i, i + CHECK_IGNORE_BATCH);
      // check-ignore prints the ignored ones; exit 1 means none are.
      // (-z needs --stdin, which runGit doesn't feed; paths are relative, one per line.)
      const checked = await git(tree, ["check-ignore", "--", ...batch.map((d) => path.relative(tree, d))]);
      const ignored = new Set(checked.code === 0 ? checked.stdout.split("\n").filter(Boolean).map((p) => path.join(tree, p)) : []);
      if (checked.code !== 0 && checked.code !== 1) return result;
      kept.push(...batch.filter((d) => !ignored.has(d)));
    }
    result.push(...kept.slice(0, MAX_EXPAND_DIRS - result.length));
    const next: string[] = [];
    for (const dir of kept) {
      const children = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const child of children) {
        if (child.isDirectory() && child.name !== ".git") next.push(path.join(dir, child.name));
      }
    }
    level = next;
  }
  return result;
}
