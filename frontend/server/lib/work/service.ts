/**
 * Keeps the Repos page's answer ready (TASK-3722).
 *
 * One watcher per process follows every tracked repository and every bot's copy
 * of it. While someone has the page open, a change re-reads only the checkout it
 * happened in. With nobody there, changes gather and are read every ten minutes;
 * opening the page shows the last answer at once and reads what gathered. That
 * answer is also saved, so it shows at once after a restart.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { WorkRepo, WorkRow, WorkTask } from "../../../src/lib/repoWork";
import type { RepoWorkFrame, WorkspaceTask, WorkTreeFrame } from "../../../src/lib/repoWorkspace";
import { runGit } from "../git";
import { isHousePreview } from "../isHousePreview";
import { mapLimit } from "../mapLimit";
import { prisma } from "../prisma";
import { listBots } from "../botInfo";
import { branchClaim, type DiscoveredWorktree } from "../repoWorktrees";
import { gitExpandDir, gitWatchDirs, watchDirectory, WorkspaceWatcher } from "../workspaceWatcher";
import { beginScan } from "../workspaceScanProgress";
import {
  countScratchFiles, discoverRepoCheckouts, loadRepoDiff, loadRepoStatus, repoAbsPath, runTreeGit,
  toHostPath, worktreeAheadBehind, type FileEntry, type RepoStatusData,
} from "../repoGit";
import { loadTasks, taskLinks, turnsOf, UserAttribution, type MatchTarget } from "./attribution";
import { readRepoCommits, refsKey, type RepoCommits } from "./commits";
import { composeRows, taskRefsOf, type ComposeInput, type ComposeTree } from "./compose";

const SCAN_CONCURRENCY = 6;
const RECONCILE_MS = 5 * 60_000;
const MAX_HASHED_BYTES = 1024 * 1024;
const SAVE_DELAY_MS = 5_000;
const SNAPSHOT_VERSION = 3;
/** Someone who hasn't opened the page for this long is no longer kept ready; their next visit builds it again. */
const IDLE_USER_MS = 3 * 24 * 60 * 60_000;

type TrackedRepo = { id: string; name: string; path: string; createdAt: Date };
type FileState = { size: number | null; mtime: number | null; hash: string | null };

type Tree = {
  id: string;
  repo: TrackedRepo;
  name: string;
  path: string;
  hostPath: string | null;
  abs: string;
  checkout: DiscoveredWorktree | null;
  status: (RepoStatusData & { base: string | null }) | null;
  /** By `<staged>\0<path>`. */
  files: Map<string, FileState>;
  scratch: number;
  error: string | null;
};

type RepoState = {
  repo: TrackedRepo;
  abs: string | null;
  unreadable: number;
  error: string | null;
  commitsError: string | null;
  commits: { key: string; value: RepoCommits } | null;
  /** When its folder, copies and commits were last all read. */
  savedAt: string | null;
};

type UserState = {
  id: string;
  attribution: UserAttribution;
  payload: Payload | null;
  listeners: Set<(payload: Payload) => void>;
  retry: ReturnType<typeof setTimeout> | null;
  matching: Promise<void> | null;
  matchAgain: boolean;
  /** When this user last had the page open. */
  seenAt: number;
};

/** Everything one user's page shows, with each piece's JSON so a stream sends only what moved. */
export type Payload = Omit<RepoWorkFrame, "rowIds" | "rows" | "treeIds" | "trees" | "tasks"> & {
  rows: Map<string, { value: WorkRow; json: string }>;
  trees: Map<string, { value: WorkTreeFrame; json: string }>;
  tasks: { value: Record<string, WorkspaceTask>; json: string };
};

const entryId = (file: Pick<FileEntry, "path" | "staged">) => `${file.staged ? 1 : 0}\0${file.path}`;
const errorText = (error: unknown) => error instanceof Error ? error.message : "unavailable";

/** What a connection has already been sent; returns the next frame, or null when nothing moved. */
export function frameSender(): (payload: Payload) => RepoWorkFrame | null {
  const sent = { rows: new Map<string, string>(), trees: new Map<string, string>(), tasks: "", head: "" };
  const changed = <T>(items: Map<string, { value: T; json: string }>, before: Map<string, string>): T[] => {
    const out: T[] = [];
    for (const [id, item] of items) {
      if (before.get(id) === item.json) continue;
      out.push(item.value);
      before.set(id, item.json);
    }
    for (const id of before.keys()) if (!items.has(id)) before.delete(id);
    return out;
  };
  return (payload) => {
    const { rows, trees, tasks, ...head } = payload;
    const removed = [...sent.rows.keys()].some((id) => !rows.has(id)) || [...sent.trees.keys()].some((id) => !trees.has(id));
    const frame: RepoWorkFrame = {
      ...head,
      rowIds: [...rows.keys()],
      rows: changed(rows, sent.rows),
      treeIds: [...trees.keys()],
      trees: changed(trees, sent.trees),
      ...(sent.tasks === tasks.json ? {} : { tasks: tasks.value }),
    };
    sent.tasks = tasks.json;
    const headJson = JSON.stringify({ ...head, generatedAt: null });
    const moved = removed || frame.rows.length > 0 || frame.trees.length > 0 || Boolean(frame.tasks) || headJson !== sent.head;
    sent.head = headJson;
    return moved ? frame : null;
  };
}

export class RepoWorkService {
  private repos: RepoState[] = [];
  private trees = new Map<string, Tree>();
  private readonly users = new Map<string, UserState>();
  private readonly watcher: WorkspaceWatcher;
  private stopWatching: (() => void) | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private saving: Promise<void> = Promise.resolve();
  private updating = true;
  private ready = false;
  private reads = 0;
  private restored: Promise<void> | null = null;

  constructor(private readonly options: { snapshotFile?: string | null; reconcileMs?: number; debounceMs?: number; idleUserMs?: number; onlyWhileOpen?: boolean } = {}) {
    this.watcher = new WorkspaceWatcher({
      listTrees: () => this.list(),
      fingerprint: async (changed) => {
        await this.read(changed);
        return { fingerprint: String(++this.reads), trees: this.trees.size, generatedAt: new Date().toISOString() };
      },
      watchDirs: (tree) => gitWatchDirs(tree, runTreeGit),
      expand: (tree, entry) => gitExpandDir(tree, entry, runTreeGit),
      watch: watchDirectory,
      reconcileMs: options.reconcileMs ?? RECONCILE_MS,
      debounceMs: options.debounceMs,
      idle: () => !this.watched,
      log: (message) => console.warn(message),
    });
  }

  start(): void {
    if (this.stopWatching) return;
    this.restored ??= this.restore();
    this.stopWatching = this.watcher.subscribe(() => {});
  }

  /** Someone has the page open. */
  private get watched(): boolean {
    return [...this.users.values()].some((user) => user.listeners.size > 0);
  }

  stop(): void {
    this.stopWatching?.();
    this.stopWatching = null;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    for (const user of this.users.values()) if (user.retry) clearTimeout(user.retry);
  }

  /** The user pressed Refresh, or added a repository. */
  async refresh(): Promise<void> {
    this.start();
    this.updating = true;
    await this.publishAll();
    await this.watcher.refresh();
  }

  async subscribe(userId: string, listener: (payload: Payload) => void): Promise<() => void> {
    this.start();
    await this.restored;
    const user = this.user(userId);
    user.listeners.add(listener);
    user.seenAt = Date.now();
    if (this.ready && !user.payload) {
      await this.publish(user);
      this.match(user, false);
    } else {
      listener(user.payload ?? await this.compose(user));
    }
    void this.catchUp();
    return () => {
      user.listeners.delete(listener);
      user.seenAt = Date.now();
      if (this.options.onlyWhileOpen && !this.watched) this.stop();
    };
  }

  /** Reads what changed while nobody had the page open; it says it is updating until then. */
  private async catchUp(): Promise<void> {
    if (!this.ready || this.updating || !this.watcher.behind) return;
    this.updating = true;
    await this.publishAll();
    await this.watcher.wake();
    this.updating = false;
    await this.publishAll();
  }

  async current(userId: string): Promise<Payload> {
    let payload: Payload | null = null;
    (await this.subscribe(userId, (next) => { payload = next; }))();
    return payload!;
  }

  /** Resolves when nothing is being read or matched for this user (tests and the accuracy check). */
  async settled(userId: string): Promise<void> {
    await this.watcher.refresh();
    await this.user(userId).matching;
  }

  private user(id: string): UserState {
    let user = this.users.get(id);
    if (!user) {
      user = { id, attribution: new UserAttribution(id), payload: null, listeners: new Set(), retry: null, matching: null, matchAgain: false, seenAt: Date.now() };
      this.users.set(id, user);
    }
    return user;
  }

  // ── Reading Git ────────────────────────────────────────────────────

  private async list(): Promise<string[]> {
    const tracked: TrackedRepo[] = await prisma.trackedRepo.findMany({ orderBy: { createdAt: "asc" } });
    const before = new Map([...this.trees.values()].map((tree) => [tree.id, tree]));
    const reposBefore = new Map(this.repos.map((state) => [state.repo.id, state]));
    const trees = new Map<string, Tree>();
    const repos: RepoState[] = [];
    for (const repo of tracked) {
      const { commits = null, savedAt = null } = reposBefore.get(repo.id) ?? {};
      const found = await repoAbsPath(repo.id);
      if (!found) {
        repos.push({ repo, abs: null, unreadable: 0, error: "folder not found", commitsError: null, commits, savedAt });
        continue;
      }
      const add = async (id: string, abs: string, checkout: DiscoveredWorktree | null) => {
        const known = before.get(id);
        trees.set(abs, {
          id, abs, repo, checkout,
          name: checkout?.name ?? repo.name,
          path: checkout?.relativePath ?? repo.path,
          hostPath: checkout ? abs : await toHostPath(abs),
          status: known?.status ?? null, files: known?.files ?? new Map(),
          scratch: known?.scratch ?? 0, error: known?.error ?? null,
        });
      };
      await add(repo.id, found.abs, null);
      let error: string | null = null;
      let unreadable = 0;
      try {
        const discovered = await discoverRepoCheckouts(repo, found.abs);
        unreadable = discovered.unreadable.length;
        for (const checkout of discovered.worktrees) await add(checkout.id, checkout.abs, checkout);
      } catch (cause) {
        error = `bots' copies could not be listed: ${errorText(cause)}`;
        for (const tree of before.values()) if (tree.repo.id === repo.id && tree.checkout) trees.set(tree.abs, { ...tree, error });
      }
      repos.push({ repo, abs: found.abs, unreadable, error, commitsError: null, commits, savedAt });
    }
    this.repos = repos;
    this.trees = trees;
    return [...trees.keys()];
  }

  private async read(changed: ReadonlySet<string> | null): Promise<void> {
    const targets = [...this.trees.values()].filter((tree) => !changed || changed.has(tree.abs));
    const progress = changed ? null : beginScan("status", "Reading changes", targets.length);
    try {
      await mapLimit(targets, SCAN_CONCURRENCY, async (tree) => {
        await this.readTree(tree, !changed);
        progress?.step(tree.repo.name);
      });
      const touched = new Set(targets.map((tree) => tree.repo.id));
      await Promise.all(this.repos.filter((state) => touched.has(state.repo.id)).map(async (state) => {
        await this.readCommits(state);
        if (!this.errorOf(state)) state.savedAt = new Date().toISOString();
      }));
    } finally {
      progress?.end();
    }
    if (!changed) {
      this.ready = true;
      this.updating = false;
    }
    this.forgetIdleUsers();
    await this.publishAll();
    for (const user of this.users.values()) this.match(user, !changed);
  }

  private forgetIdleUsers(): void {
    const before = Date.now() - (this.options.idleUserMs ?? IDLE_USER_MS);
    for (const user of this.users.values()) {
      if (user.listeners.size || user.matching || user.seenAt >= before) continue;
      if (user.retry) clearTimeout(user.retry);
      this.users.delete(user.id);
    }
  }

  private async readTree(tree: Tree, full: boolean): Promise<void> {
    try {
      const status = await loadRepoStatus(tree.abs);
      const parent = tree.checkout ? this.trees.get(this.repos.find((state) => state.repo.id === tree.repo.id)?.abs ?? "") : null;
      const counts = tree.checkout ? await worktreeAheadBehind(tree.abs, status.upstream, parent?.status?.upstream ?? null) : null;
      const files = new Map<string, FileState>();
      for (const file of status.files) files.set(entryId(file), await this.fileState(tree, file));
      // Tens of thousands of files on a busy install: counted on full reads only.
      if (full && !tree.checkout) tree.scratch = await countScratchFiles(tree.abs);
      tree.status = { ...status, ...(counts ?? {}), base: counts?.base ?? status.upstream };
      tree.files = files;
      tree.error = null;
    } catch (error) {
      // Keep the last good read; it is shown as out of date, never as clean.
      tree.error = errorText(error);
    }
  }

  private async fileState(tree: Tree, file: FileEntry): Promise<FileState> {
    const abs = path.join(tree.abs, file.path);
    const stat = await fs.lstat(abs).catch(() => null);
    // A deletion's time is when its folder last changed.
    if (!stat) return { size: null, mtime: (await fs.stat(path.dirname(abs)).catch(() => null))?.mtimeMs ?? null, hash: null };
    const before = tree.files.get(entryId(file));
    if (before && before.size === stat.size && before.mtime === stat.mtimeMs) return before;
    const hash = stat.isFile() && stat.size <= MAX_HASHED_BYTES
      ? await fs.readFile(abs).then((bytes) => createHash("sha1").update(bytes).digest("hex"), () => null) : null;
    return { size: stat.size, mtime: stat.mtimeMs, hash };
  }

  private async readCommits(state: RepoState): Promise<void> {
    if (!state.abs) return;
    try {
      const checkouts = [...this.trees.values()].filter((tree) => tree.repo.id === state.repo.id).map((tree) => ({
        id: tree.id, branch: this.branchOf(tree), head: tree.status?.head ?? tree.checkout?.head ?? null,
      }));
      // The day is part of the key so work leaves the recent list on time.
      const key = createHash("sha1").update(JSON.stringify([await refsKey(runGit, state.abs), checkouts, new Date().toDateString()])).digest("hex");
      if (state.commits?.key !== key) state.commits = { key, value: await readRepoCommits(runGit, state.abs, checkouts) };
      state.commitsError = null;
    } catch (error) {
      state.commitsError = `commits could not be read: ${errorText(error)}`;
    }
  }

  private errorOf(state: RepoState): string | null {
    return state.error ?? state.commitsError ?? (state.abs ? this.trees.get(state.abs)?.error ?? null : null);
  }

  private branchOf(tree: Tree): string | null {
    if (!tree.status) return tree.checkout?.branch ?? null;
    return tree.status.branch && tree.status.branch !== "(detached)" ? tree.status.branch : null;
  }

  // ── Who made it ────────────────────────────────────────────────────

  private targets(): MatchTarget[] {
    return [...this.trees.values()].flatMap((tree) => (tree.status?.files ?? []).map((file): MatchTarget => {
      const state = tree.files.get(entryId(file));
      const aliases = [tree.name, tree.repo.name, tree.path, tree.abs, path.basename(tree.abs), tree.checkout?.recordedPath ?? null];
      return {
        key: `${tree.id}\0${entryId(file)}`,
        version: this.version(file, state, true),
        mtime: state?.mtime ?? null,
        treeId: tree.id,
        repoKey: tree.name,
        aliases: [...new Set(aliases.filter((alias): alias is string => Boolean(alias)))],
        path: file.path,
        staged: file.staged,
        status: file.status,
        read: () => loadRepoDiff(tree.abs, file.path, file.staged, { known: file }),
      };
    }));
  }

  /** `exact` moves on every save; otherwise equal content in two copies reads the same. */
  private version(file: FileEntry, state: FileState | undefined, exact: boolean): string {
    const bytes = file.staged ? "" : exact || !state?.hash ? `${state?.size}:${state?.mtime}` : state.hash;
    return `${file.status}|${file.rev ?? ""}|${bytes}`;
  }

  /** One matching run per user at a time; it follows a read and never holds one up. */
  private match(user: UserState, retryFailed: boolean): void {
    if (user.matching) {
      user.matchAgain = true;
      return;
    }
    if (user.retry) clearTimeout(user.retry);
    user.retry = null;
    user.matching = (async () => {
      let retry = retryFailed;
      let more: boolean;
      do {
        user.matchAgain = false;
        const result = await user.attribution.update(this.targets(), { retryFailed: retry });
        retry = false;
        more = result.more;
        if (result.changed) await this.publish(user);
        if (result.retryIn !== null && this.stopWatching) {
          if (user.retry) clearTimeout(user.retry);
          user.retry = setTimeout(() => { user.retry = null; this.match(user, false); }, result.retryIn);
          user.retry.unref();
        }
      } while (user.matchAgain || more);
    })().catch((error: unknown) => console.warn(`repo work: ${errorText(error)}`)).finally(() => { user.matching = null; });
  }

  // ── Building and sending ───────────────────────────────────────────

  private async publishAll(): Promise<void> {
    await Promise.all([...this.users.values()].map((user) =>
      this.publish(user).catch((error: unknown) => console.warn(`repo work: ${errorText(error)}`))));
  }

  private async publish(user: UserState): Promise<void> {
    // Until everything has been read once, the saved copy is the better answer.
    const payload = this.ready ? await this.compose(user) : user.payload && { ...user.payload, updating: this.updating };
    if (!payload) return;
    user.payload = payload;
    for (const listener of user.listeners) {
      try { listener(payload); } catch { /* a closed stream unsubscribes itself */ }
    }
    if (this.ready) this.scheduleSave();
  }

  private warnings(): string[] {
    const trees = [...this.trees.values()].filter((tree) => tree.error)
      .map((tree) => `${tree.name}: could not be read, showing the last known changes`);
    return [...this.repos.flatMap((state) => [state.error, state.commitsError].flatMap((error) => error ? [`${state.repo.name}: ${error}`] : [])), ...trees];
  }

  private async compose(user: UserState): Promise<Payload> {
    const [linkOf, roster] = await Promise.all([taskLinks(user.id, user.attribution), listBots()]);
    const bots = new Set(roster.map((bot) => bot.slug));
    const folders = new Map(this.repos.map((state) => [state.repo.id, path.basename(state.abs ?? "")]));
    const trees = [...this.trees.values()];
    const composed: ComposeTree[] = trees.map((tree) => ({
      id: tree.id, repoId: tree.repo.id, repoName: tree.name, main: !tree.checkout, branch: this.branchOf(tree), stale: Boolean(tree.error),
      claim: tree.checkout && branchClaim(this.branchOf(tree), path.basename(tree.abs), folders.get(tree.repo.id) ?? "", bots),
      files: (tree.status?.files ?? []).map((file) => {
        const state = tree.files.get(entryId(file));
        return {
          path: file.path, staged: file.staged, added: file.added, deleted: file.deleted,
          version: this.version(file, state, false), mtime: state?.mtime ?? null,
        };
      }),
    }));
    const owned = (treeId: string, file: Pick<FileEntry, "path" | "staged">) => {
      const found = user.attribution.get(`${treeId}\0${entryId(file)}`);
      return found.state !== "matched" ? found : {
        ...found, candidates: found.candidates.map((candidate) => ({ ...candidate, taskAssociation: linkOf(candidate) })),
      };
    };
    const base = {
      trees: composed,
      commits: new Map(this.repos.flatMap((state) => state.commits ? [[state.repo.id, state.commits.value] as const] : [])),
      owner: owned,
      staleRepos: new Set(this.repos.filter((state) => !state.abs || state.commitsError).map((state) => state.repo.id)),
    } satisfies Partial<ComposeInput>;
    const linkedIds = new Set(composed.flatMap((tree) => tree.files.flatMap((file) => {
      const owner = owned(tree.id, file);
      return owner.state !== "matched" ? [] : owner.candidates.flatMap(({ taskAssociation: link }) =>
        link.status === "unique" ? [link.task.id] : link.status === "ambiguous" ? link.tasks.map((task) => task.id) : []);
    })));
    const tasks = await loadTasks(taskRefsOf(base), linkedIds);
    const rows = composeRows({
      ...base,
      tasks: new Map(tasks.map((task) => [task.shortId, { shortId: task.shortId, id: task.id, title: task.title, status: task.status } satisfies WorkTask])),
      now: Date.now(),
    });
    const taskMap = Object.fromEntries(tasks.filter((task) => linkedIds.has(task.id)).sort((a, b) => a.id.localeCompare(b.id)).map((task) => [task.id, task]));
    return {
      generatedAt: new Date().toISOString(),
      updating: this.updating,
      ready: this.ready,
      warnings: this.warnings(),
      repos: this.repos.map((state): WorkRepo => {
        const own = trees.filter((tree) => tree.repo.id === state.repo.id);
        const main = own.find((tree) => !tree.checkout);
        return {
          id: state.repo.id, name: state.repo.name, path: state.repo.path, createdAt: state.repo.createdAt.toISOString(),
          branch: main ? this.branchOf(main) : null, copies: own.length - (main ? 1 : 0),
          scratchFiles: main?.scratch ?? 0, unreadable: state.unreadable, error: this.errorOf(state),
          savedAt: this.errorOf(state) ? state.savedAt : null,
        };
      }),
      rows: new Map(rows.map((row) => [row.id, { value: row, json: JSON.stringify(row) }])),
      trees: new Map(trees.map((tree) => {
        const value = this.treeFrame(tree, owned);
        return [tree.id, { value, json: JSON.stringify(value) }];
      })),
      tasks: { value: taskMap, json: JSON.stringify(taskMap) },
    };
  }

  private treeFrame(tree: Tree, owner: (treeId: string, file: FileEntry) => ReturnType<ComposeInput["owner"]>): WorkTreeFrame {
    const files = tree.status?.files ?? [];
    const attributions = files.flatMap((file): WorkTreeFrame["attributions"] => {
      const found = owner(tree.id, file) as { state: string } & Partial<WorkTreeFrame["attributions"][number]>;
      return found.state !== "matched" ? [] : [{
        repoId: tree.id, repoKey: tree.name, path: file.path, staged: file.staged,
        ownership: found.ownership!, unmatchedChanges: found.unmatchedChanges!, candidates: found.candidates!,
      }];
    });
    return {
      repo: { id: tree.id, name: tree.name, path: tree.path },
      kind: tree.checkout ? "worktree" : "repo",
      parentId: tree.checkout ? tree.repo.id : null,
      owner: null,
      branch: this.branchOf(tree) ?? "",
      upstream: tree.status?.base ?? null,
      ahead: tree.status?.ahead ?? 0,
      behind: tree.status?.behind ?? 0,
      stale: Boolean(tree.error),
      files: files.map((file) => ({
        ...file,
        repoId: tree.id, repoKey: tree.name, repoName: tree.name, repoPath: tree.path, repoHostPath: tree.hostPath,
        readOnly: Boolean(tree.checkout),
        // Moves on every save, so an open diff knows to reload.
        version: this.version(file, tree.files.get(entryId(file)), true),
      })),
      attributions,
      turns: turnsOf(attributions.flatMap((file) => file.candidates)),
    };
  }

  // ── The saved copy ─────────────────────────────────────────────────

  private get file(): string | null {
    return this.options.snapshotFile === undefined ? path.join(os.tmpdir(), "bawthub-repo-work.json") : this.options.snapshotFile;
  }

  private scheduleSave(): void {
    if (!this.file) return;
    this.saveTimer ??= setTimeout(() => {
      this.saveTimer = null;
      void this.save().catch((error: unknown) => console.warn(`repo work: not saved: ${errorText(error)}`));
    }, SAVE_DELAY_MS);
    this.saveTimer.unref();
  }

  /** One at a time: saves share a temporary file. */
  save(): Promise<void> {
    const next = this.saving.then(() => this.writeSnapshot());
    this.saving = next.catch(() => {});
    return next;
  }

  private async writeSnapshot(): Promise<void> {
    const file = this.file;
    if (!file) return;
    const users = [...this.users.values()].filter((user) => user.payload).map((user) => {
      const payload = user.payload!;
      return {
        id: user.id,
        seenAt: user.seenAt,
        entries: user.attribution.save(),
        payload: {
          ...payload,
          rows: [...payload.rows.values()].map((row) => row.value),
          tasks: payload.tasks.value,
          // Prompts stay in the database.
          trees: [...payload.trees.values()].map(({ value }) => ({
            ...value,
            turns: value.turns.map((turn) => ({ ...turn, prompt: null })),
            attributions: value.attributions.map((entry) => ({
              ...entry, candidates: entry.candidates.map((candidate) => ({ ...candidate, prompt: null })),
            })),
          })),
        },
      };
    });
    const next = `${file}.${process.pid}`;
    await fs.writeFile(next, JSON.stringify({ version: SNAPSHOT_VERSION, users }), { mode: 0o600 });
    await fs.rename(next, file);
  }

  private async restore(): Promise<void> {
    const file = this.file;
    if (!file) return;
    try {
      // Only a copy this server wrote; /tmp is shared.
      const stat = await fs.lstat(file);
      if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid())) return;
      const saved = JSON.parse(await fs.readFile(file, "utf8")) as { version: number; users: Array<Record<string, never>> };
      if (saved.version !== SNAPSHOT_VERSION) return;
      for (const entry of saved.users as unknown as Array<{
        id: string;
        /** Missing in a copy saved before this was recorded. */
        seenAt?: number;
        entries: Parameters<UserAttribution["restore"]>[0];
        payload: Omit<RepoWorkFrame, "rowIds" | "treeIds"> & { tasks: Record<string, WorkspaceTask> };
      }>) {
        const user = this.user(entry.id);
        user.seenAt = entry.seenAt ?? user.seenAt;
        user.attribution.restore(entry.entries);
        const { rows, trees, tasks, ...head } = entry.payload;
        user.payload ??= {
          ...head,
          updating: true,
          rows: new Map(rows.map((row) => [row.id, { value: row, json: JSON.stringify(row) }])),
          trees: new Map(trees.map((tree) => [tree.repo.id, { value: tree, json: JSON.stringify(tree) }])),
          tasks: { value: tasks, json: JSON.stringify(tasks) },
        };
      }
    } catch {
      // No saved copy, or one from another version: the first read fills in.
    }
  }
}

let shared: RepoWorkService | null = null;

export function repoWork(): RepoWorkService {
  return shared ??= new RepoWorkService({ onlyWhileOpen: isHousePreview() });
}
