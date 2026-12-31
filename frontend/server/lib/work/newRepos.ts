/**
 * Lists a repository in Repos when it appears in the workspace folder, whoever
 * cloned or created it (TASK-4927), or in the folder a bot works in while it has
 * no computer access (TASK-5058).
 *
 * Each folder is listed once: the paths already seen are remembered, so a
 * repository the user stops tracking stays off the list, also after a restart,
 * and one created while the server was down is still found.
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "../prisma";
import { BOT_FOLDERS_ROOT, REPOS_ROOT } from "../repoGit";
import { watchDirectory, type Closer } from "../workspaceWatcher";

const SEEN = { entityId_key: { entityId: "_global", key: "repos.seen" } };
/** The workspace folder and one level of plain folders in it (`projects/app`). */
const MAX_DEPTH = 2;
const MAX_WATCHED_DIRS = 500;
const SETTLE_MS = 1_000;

type Db = Pick<PrismaClient, "trackedRepo" | "userPreference">;

const isMissing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException)?.code ?? "");

/** Finished repositories under `root`, and the folders where the next one can appear. */
async function findRepos(root: string): Promise<{ repos: string[]; watch: string[]; empty: boolean }> {
  const repos: string[] = [];
  const watch = [root];
  const visit = async (dir: string, depth: number) => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    await Promise.all(entries.map(async (entry) => {
      // Dot folders hold bots' own copies and scratch; a link leads somewhere listed under its own name.
      if (!entry.isDirectory() || entry.name.startsWith(".")) return;
      const abs = path.join(dir, entry.name);
      const git = path.join(abs, ".git");
      const stat = await fs.lstat(git).catch(() => null);
      if (stat?.isDirectory()) {
        // Git writes the index last when cloning, and at the first `git add` in a new project.
        if (await fs.lstat(path.join(git, "index")).catch(() => null)) repos.push(path.relative(root, abs));
        else watch.push(git);
        return;
      }
      // A .git file is a second checkout of a repository, shown under that one.
      if (stat) return;
      watch.push(abs);
      if (depth < MAX_DEPTH) await visit(abs, depth + 1).catch(() => { /* gone or unreadable */ });
    }));
    if (dir === root) empty = entries.length === 0;
  };
  let empty = true;
  await visit(root, 1);
  return { repos: repos.sort(), watch, empty };
}

/** The same in every bot's folders (`<bot>/<person>`), by whole path. */
async function findBotRepos(root: string): Promise<{ repos: string[]; watch: string[]; empty: boolean }> {
  const folders = async (dir: string) => (await fs.readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name));
  const bots = await folders(root);
  const people = (await Promise.all(bots.map(folders))).flat();
  // One that can't be read yet is looked at again when its permissions change.
  const found = await Promise.all(people.map(async (dir) => ({ dir, ...await findRepos(dir).catch(() => ({ repos: [], watch: [] })) })));
  return {
    repos: found.flatMap(({ dir, repos }) => repos.map((repo) => path.join(dir, repo))).sort(),
    watch: [root, ...bots, ...found.flatMap(({ watch }) => watch)],
    empty: bots.length === 0,
  };
}

/** When and how a repository began, by its own log; a copied folder has the same first line. */
async function firstEntry(repo: string): Promise<string | null> {
  const log = await fs.readFile(path.join(repo, ".git", "logs", "HEAD"), "utf8").catch(() => "");
  return log.split("\n", 1)[0] || null;
}

export class NewRepos {
  private readonly watchers = new Map<string, Closer>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private stopped = false;
  /** The remembered paths as stored. */
  private saved: string | null = null;
  /** What this server found last time. */
  private known: Set<string> | null = null;
  private readonly root: string;
  private readonly botRoot: string;

  constructor(private readonly options: {
    /** The list changed. */
    onAdded: () => void;
    root?: string;
    botRoot?: string;
    db?: Db;
    settleMs?: number;
  }) {
    this.root = options.root ?? REPOS_ROOT;
    this.botRoot = options.botRoot ?? BOT_FOLDERS_ROOT;
  }

  start(): void {
    void this.check();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
  }

  /** One look at a time; something that appears during one is seen by the next. */
  check(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.look()
      .catch((error: unknown) => console.warn(`new repositories: ${error instanceof Error ? error.message : "check failed"}`))
      .finally(() => {
        this.running = null;
        if (this.again) {
          this.again = false;
          this.soon();
        }
      });
    return this.running;
  }

  private soon(): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.check();
    }, this.options.settleMs ?? SETTLE_MS);
    this.timer.unref();
  }

  private async look(): Promise<void> {
    const [shared, bots] = await Promise.all([findRepos(this.root), findBotRepos(this.botRoot)]);
    const repos = [...shared.repos, ...bots.repos];
    // A folder made between the look and its watch would be missed, so look once more.
    if (this.watch([...shared.watch.slice(0, MAX_WATCHED_DIRS), ...bots.watch.slice(0, MAX_WATCHED_DIRS)])) this.again = true;
    // Read before the list: another server adds the row first, then remembers it.
    const remembered = await this.seen();

    const db = this.options.db ?? prisma;
    const tracked = new Set((await db.trackedRepo.findMany({ select: { path: true } })).map((repo) => repo.path));
    // First run: leave what an owner who already uses Repos chose not to add.
    const before = remembered ?? (tracked.size ? shared.repos : []);
    const seen = new Set(before);
    const added = repos.filter((repo) => !seen.has(repo) && !tracked.has(repo));
    for (const repo of added) {
      if (await this.moved(db, repo, tracked)) continue;
      await db.trackedRepo.upsert({ where: { path: repo }, create: { name: path.basename(repo), path: repo }, update: {} });
    }
    // A deleted folder is forgotten, so the same project downloaded again is listed again.
    // An empty root may be one that isn't mounted; forgetting everything would list it all again later.
    const kept = (await Promise.all(before.map(async (repo) =>
      (path.isAbsolute(repo) ? bots.empty : shared.empty)
        || await fs.lstat(path.resolve(this.root, repo)).then(() => true, (error) => !isMissing(error)) ? [repo] : []))).flat();
    const value = JSON.stringify([...new Set([...kept, ...repos])].sort());
    if (value !== this.saved) {
      await db.userPreference.upsert({ where: SEEN, create: { ...SEEN.entityId_key, value }, update: { value } });
    }
    if (added.length) console.log(`[repos] listed ${added.join(", ")}`);
    // Another server on the same database may have listed it first; this one's page still has to show it.
    const known = this.known;
    this.known = new Set(repos);
    if (added.length || (known && repos.some((repo) => !known.has(repo) && tracked.has(repo)))) this.options.onAdded();
  }

  /**
   * A bot that got computer access carries on in a copy in the workspace folder:
   * the project keeps its one place in the list, which now leads to that copy.
   * When several bots' folders hold that project, nothing tells which one moved,
   * so they all stay and the copy gets its own place.
   */
  private async moved(db: Db, repo: string, tracked: ReadonlySet<string>): Promise<boolean> {
    const began = path.isAbsolute(repo) ? null : await firstEntry(path.join(this.root, repo));
    if (!began) return false;
    const from: string[] = [];
    for (const listed of tracked) {
      if (path.isAbsolute(listed) && await firstEntry(listed) === began) from.push(listed);
    }
    if (from.length !== 1) return false;
    return (await db.trackedRepo.updateMany({ where: { path: from[0] }, data: { path: repo } })).count > 0;
  }

  /** The remembered paths; null when nothing was remembered yet. */
  private async seen(): Promise<string[] | null> {
    this.saved = (await (this.options.db ?? prisma).userPreference.findUnique({ where: SEEN }))?.value ?? null;
    return this.saved === null ? null : JSON.parse(this.saved) as string[];
  }

  /** True when a folder is watched that wasn't before. */
  private watch(dirs: string[]): boolean {
    if (this.stopped) return false;
    const wanted = new Set(dirs);
    for (const [dir, watcher] of this.watchers) {
      if (wanted.has(dir)) continue;
      watcher.close();
      this.watchers.delete(dir);
    }
    let more = false;
    for (const dir of wanted) {
      if (this.watchers.has(dir)) continue;
      // In a bot's folder, a person's folder that can be read from now on counts too.
      const any = path.dirname(dir) === this.botRoot;
      const watcher = watchDirectory(dir, (_name, event) => { if (any || event === "rename") this.soon(); }, () => {
        this.watchers.get(dir)?.close();
        this.watchers.delete(dir);
        this.soon();
      });
      if (!watcher) continue;
      this.watchers.set(dir, watcher);
      more = true;
    }
    return more;
  }
}
