/**
 * Pushes Repos-page changes instead of having every open page poll (TASK-2109).
 *
 * While it has a listener, one watcher per process inotify-watches each tracked tree's Git metadata (HEAD,
 * index, refs) and the directories Git sees (tracked or untracked, never
 * ignored, so no node_modules). A change re-reads only the trees it happened in
 * and publishes only when the result moved. A slow reconcile re-arms
 * the watch set (new trees, new directories) and repairs a missed inotify
 * event; with nobody listening, nothing runs. While its owner says nobody is
 * looking, changes are gathered and read at a much slower pace (F126).
 */
import fs from "node:fs";
import path from "node:path";

export type WorkspaceFingerprintEvent = { fingerprint: string; trees: number; generatedAt: string };
export type Closer = { close(): void };

export type WatcherDeps = {
  listTrees(): Promise<string[]>;
  /** Re-reads the changed trees; null means every tree. */
  fingerprint(changed: ReadonlySet<string> | null): Promise<WorkspaceFingerprintEvent>;
  /** The directories to watch for one tree; empty when it cannot be read. */
  watchDirs(tree: string): Promise<string[]>;
  /** `onChange` receives the changed entry's name when the platform reports it. */
  /** onLost: the directory itself was deleted, moved or can't be watched any more. */
  watch(dir: string, onChange: (name: string | null) => void, onLost: () => void): Closer | null;
  /**
   * The directories to start watching for an entry that just appeared in a
   * watched directory: the entry and its subdirectories when it is a directory
   * Git does not ignore, else none.
   */
  expand?(tree: string, entry: string): Promise<string[]>;
  reconcileMs?: number;
  debounceMs?: number;
  /** Longest a steady stream of changes can put off a pass. */
  maxWaitMs?: number;
  maxDirs?: number;
  /** True while nobody is looking. The owner calls wake() when someone is. */
  idle?(): boolean;
  /** Idle: how long changes gather before one pass reads them. */
  idleWaitMs?: number;
  /** Idle: how old the last full read may get. */
  idleReconcileMs?: number;
  log?: (message: string) => void;
};

/** Repairs only: inotify drives detection. */
export const WORKSPACE_RECONCILE_MS = 30_000;
const DEBOUNCE_MS = 300;
const MAX_WAIT_MS = 2_000;
const IDLE_WAIT_MS = 10 * 60_000;
const IDLE_RECONCILE_MS = 60 * 60_000;
/** Well under the host's inotify budget; trees past it fall back to the reconcile. */
const MAX_WATCHED_DIRS = 20_000;

type Listener = (event: WorkspaceFingerprintEvent) => void;

export class WorkspaceWatcher {
  private readonly listeners = new Set<Listener>();
  private readonly watchers = new Map<string, { closer: Closer; tree: string }>();
  /** Entries seen by inotify since the last pass; drained (never dropped) by the next one. */
  private readonly pendingEntries = new Map<string, string>();
  private readonly changedTrees = new Set<string>();
  private changedSince = 0;
  private last: WorkspaceFingerprintEvent | null = null;
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private rearmNext = false;
  private capped = false;
  /** When every tree was last read. */
  private fullAt = 0;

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
    this.reconcileTimer = setInterval(() => {
      if (!this.deps.idle?.() || this.fullReadOlderThan(this.deps.idleReconcileMs ?? IDLE_RECONCILE_MS)) void this.run(true);
    }, this.deps.reconcileMs ?? WORKSPACE_RECONCILE_MS);
    this.run(true);
  }

  private stop(): void {
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.reconcileTimer = this.debounceTimer = null;
    for (const watcher of this.watchers.values()) watcher.closer.close();
    this.watchers.clear();
    this.pendingEntries.clear();
    this.changedTrees.clear();
    // A later subscriber starts from a fresh read, never a stale baseline.
    this.last = null;
    this.fullAt = 0;
  }

  private fullReadOlderThan(ms: number): boolean {
    return Date.now() - this.fullAt >= ms;
  }

  /** True when a change, or the usual full read, was left waiting while idle. */
  get behind(): boolean {
    return this.changedTrees.size > 0 || this.rearmNext || this.fullReadOlderThan(this.deps.reconcileMs ?? WORKSPACE_RECONCILE_MS);
  }

  /** Someone is looking: reads what gathered while idle now, instead of when its
   * wait ends. Waits for the pass that reads it and no longer: with files
   * changing all the time, another pass is always under way. */
  async wake(): Promise<void> {
    if (!this.behind) return;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
    const underWay = this.running !== null;
    await this.run(this.fullReadOlderThan(this.deps.reconcileMs ?? WORKSPACE_RECONCILE_MS));
    // That one began too early to have read everything; run() started the next.
    if (underWay) await this.running;
  }

  /** Re-reads everything now, and lists the trees again. */
  refresh(): Promise<void> {
    return this.run(true);
  }

  /** A watched directory changed: one recompute per burst. */
  private changed(tree: string, dir: string, name: string | null): void {
    // A new directory (even an empty one that gets its first file later) is
    // armed on the next pass, not at the reconcile.
    if (name && this.deps.expand) this.pendingEntries.set(path.join(dir, name), tree);
    this.changedTrees.add(tree);
    // A checkout was added or removed: its folder is only watched after a relist.
    if (isCheckoutRegistry(dir)) this.rearmNext = true;
    const idle = this.deps.idle?.() ?? false;
    if (idle && this.debounceTimer) return;
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    else this.changedSince = Date.now();
    const left = (this.deps.maxWaitMs ?? MAX_WAIT_MS) - (Date.now() - this.changedSince);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.run(false);
    }, idle ? this.deps.idleWaitMs ?? IDLE_WAIT_MS : Math.max(0, Math.min(this.deps.debounceMs ?? DEBOUNCE_MS, left)));
  }

  /** One pass at a time; a change during a pass runs one more after it. */
  private run(rearm: boolean): Promise<void> {
    if (rearm) this.rearmNext = true;
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const relist = this.rearmNext;
    this.rearmNext = false;
    this.running = this.pass(relist)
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
    const changed = rearm ? null : new Set(this.changedTrees);
    this.changedTrees.clear();
    const next = await this.deps.fingerprint(changed).catch((error: unknown) => {
      // Nothing read is lost: the next pass covers these trees again.
      if (changed) for (const tree of changed) this.changedTrees.add(tree);
      else this.rearmNext = true;
      throw error;
    });
    if (rearm) this.fullAt = Date.now();
    if (!this.listeners.size) return;
    if (this.last?.fingerprint === next.fingerprint) return;
    this.last = next;
    for (const listener of this.listeners) {
      try { listener(next); } catch { /* a closed stream unsubscribes itself */ }
    }
  }

  private add(dir: string, tree: string): void {
    if (this.watchers.has(dir)) return;
    const closer = this.deps.watch(dir, (name) => this.changed(tree, dir, name), () => this.lost(dir, tree));
    if (closer) this.watchers.set(dir, { closer, tree });
  }

  /** [dir] was deleted or moved: its watch, and any below it, follows the old
   * directory. Drop them, and arm the path again if something is there. */
  private lost(dir: string, tree: string): void {
    for (const [watched, watcher] of this.watchers) {
      if (watched !== dir && !watched.startsWith(dir + path.sep)) continue;
      watcher.closer.close();
      this.watchers.delete(watched);
    }
    // Git metadata and a tree's own root are only listed by a full relist.
    if (dir === tree || isGitMetadata(dir)) this.rearmNext = true;
    this.changed(tree, path.dirname(dir), path.basename(dir));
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
    const listed: Array<{ tree: string; dirs: string[] }> = [];
    for (const tree of await this.deps.listTrees()) {
      if (tree.includes("\0")) continue;
      listed.push({ tree, dirs: await this.deps.watchDirs(tree).catch(() => []) });
    }
    // Git metadata first: past the cap, commits and branches are still seen at once.
    for (const metadata of [true, false]) {
      for (const { tree, dirs } of listed) {
        for (const dir of dirs) {
          if (wanted.size >= limit) break;
          if (isGitMetadata(dir) === metadata && !wanted.has(dir)) wanted.set(dir, tree);
        }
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

const isGitMetadata = (dir: string) => dir.split(path.sep).includes(".git");
const isCheckoutRegistry = (dir: string) => dir.endsWith(path.join(".git", "worktrees"));

/** Non-recursive inotify watch; null when the directory cannot be watched. */
export function watchDirectory(dir: string, onChange: (name: string | null, event: string) => void, onLost: () => void): Closer | null {
  try {
    const watcher = fs.watch(dir, { persistent: false }, (event, name) => {
      // inotify names the directory itself when it is deleted or moved. An entry
      // with its directory's own name looks the same; arming again is harmless.
      if (event === "rename" && name === path.basename(dir)) onLost();
      else onChange(name ? String(name) : null, event);
    });
    watcher.on("error", onLost);
    return watcher;
  } catch {
    return null;
  }
}

/**
 * Git metadata (worktree and common dir, branches, tags, registered checkouts) plus the tree root and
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
  const dirs = new Set([tree, gitDir, commonDir, ...[
    ["refs", "heads"], ["refs", "remotes", "origin"], ["refs", "tags"], ["worktrees"],
  ].map((parts) => path.join(commonDir, ...parts)).filter((dir) => fs.existsSync(dir))]);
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
