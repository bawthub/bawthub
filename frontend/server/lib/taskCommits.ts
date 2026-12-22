/**
 * TASK-1599: read-only lookup of one task's commits, by the `TASK-N` subject prefix
 * that every commit carries by rule.
 *
 * A turn can edit files for several tasks, so a task's file list comes from its
 * own commits, not from its linked turns. Rules:
 * - The task reference is validated before it reaches a Git argument.
 * - `--grep` only narrows the search. A commit counts only when its SUBJECT
 *   starts with the reference, so a body line naming another task never matches,
 *   and TASK-155 never matches TASK-1556.
 * - History is the repo's canonical branch unioned with origin/<canonical>, never
 *   HEAD (it may be detached or parked). Local, unpushed commits still count.
 * - The task's own branches (a local branch whose name holds the reference, e.g.
 *   `bot/TASK-N-slug`) count too, so work still waiting for integration shows
 *   (TASK-3602). A branch commit whose subject already landed on the canonical
 *   branch (integration cherry-picks) is dropped as a duplicate.
 * - Results are cached by (repo, branch tips, task), so reopening the popup does
 *   not rerun `git log` for every tracked repo.
 */
import { execFile } from "node:child_process";

export const TASK_REF_PATTERN = /^TASK-\d+$/;
const MAX_COMMITS = 200;
const MAX_FILES = 400;
const MAX_BYTES = 1_048_576;
const CACHE_LIMIT = 100;

export type TaskCommitChange = {
  hash: string;
  /** Path after this commit (the old path for a delete). */
  path: string;
  /** Rename source in this commit. */
  oldPath: string | null;
  status: "A" | "M" | "D" | "R" | "T";
  /** Line counts for this commit's change; null for binary files. */
  additions: number | null;
  deletions: number | null;
};

export type TaskCommit = {
  hash: string;
  subject: string;
  committedAt: string;
  pushed: boolean;
};

export type TaskCommitFile = {
  /** Path at the task's last commit touching it. */
  path: string;
  /** Path before the task's first commit, when the task renamed it. */
  oldPath: string | null;
  changeKind: "added" | "modified" | "deleted" | "renamed";
  /** This file's task commits, oldest first. */
  commits: TaskCommitChange[];
  /** Another commit touched the file between the task's first and last commit. */
  includesOtherCommits: boolean;
  /** Net line counts across the task's span; null for binary or unknown. */
  additions: number | null;
  deletions: number | null;
};

export type TaskCommitsInRepo = {
  branch: string;
  commits: TaskCommit[];
  files: TaskCommitFile[];
  truncated: boolean;
};

export type CommitFileContent = {
  oldText: string;
  newText: string;
  binary: boolean;
  truncated: boolean;
};

/** Returns the canonical `TASK-N` or null; nothing else reaches Git. */
export function parseTaskRef(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim();
  return TASK_REF_PATTERN.test(value) ? value : null;
}

/** True only when the subject itself starts with the exact reference. */
export function subjectIsTask(subject: string, taskRef: string): boolean {
  if (!subject.startsWith(taskRef)) return false;
  return !/[0-9]/.test(subject.charAt(taskRef.length));
}

/** The task reference a commit subject carries, if any. */
export function subjectTaskRef(subject: string): string | null {
  return /^(TASK-\d+)(?![0-9])/.exec(subject)?.[1] ?? null;
}

function git(cwd: string, args: string[], timeout = 5000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-c", "safe.directory=*", "--literal-pathspecs", ...args], {
      cwd, encoding: "buffer", timeout, maxBuffer: MAX_BYTES * 4,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_REPLACE_OBJECTS: "1" },
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

async function gitText(cwd: string, args: string[]): Promise<string> {
  return (await git(cwd, args)).toString("utf8");
}

async function refExists(cwd: string, ref: string): Promise<boolean> {
  try {
    await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

/** Local branches named for this task (`caid/TASK-12-slug`, `TASK-12`), never TASK-123. */
async function taskBranches(cwd: string, taskRef: string): Promise<string[]> {
  const pattern = new RegExp(`(^|[/_-])${taskRef}([^0-9]|$)`);
  const output = await gitText(cwd, ["for-each-ref", "--format=%(refname)", "refs/heads/"]);
  return output.split("\n").filter((ref) => ref && pattern.test(ref.slice("refs/heads/".length)));
}

/** branch.canonical, else main, else master. Never HEAD. */
export async function canonicalBranch(cwd: string): Promise<string | null> {
  const candidates: string[] = [];
  try {
    const configured = (await gitText(cwd, ["config", "--get", "branch.canonical"])).trim();
    if (/^[A-Za-z0-9._/-]+$/.test(configured) && !configured.startsWith("-")) candidates.push(configured);
  } catch {
    // Not configured.
  }
  candidates.push("main", "master");
  for (const name of candidates) {
    if (await refExists(cwd, `refs/heads/${name}`)) return name;
  }
  return null;
}

/**
 * Subject-matching commits, newest first. No `--max-count`: `--grep` also matches
 * body lines, so capping candidates could drop real subject matches behind
 * newer body-only mentions. Callers cap after this filter.
 */
async function logTaskCommits(cwd: string, refs: string[], taskRef: string, since: string | null) {
  const args = ["log", "--no-merges", "-E", `--grep=^${taskRef}([^0-9]|$)`, "--format=%H%x1f%cI%x1f%s"];
  if (since) args.push(`--since=${since}`);
  const output = await gitText(cwd, [...args, ...refs, "--"]);
  return output.split("\n").filter(Boolean).map((line) => {
    const [hash, committedAt, subject = ""] = line.split("\x1f");
    return { hash, committedAt, subject };
  }).filter((commit) => subjectIsTask(commit.subject, taskRef));
}

type LineCounts = { additions: number | null; deletions: number | null };
const NO_COUNTS: LineCounts = { additions: null, deletions: null };

/** `--numstat -z` output keyed by the post-change path ("-" counts = binary). */
export function parseNumstat(raw: string): Map<string, LineCounts> {
  const counts = new Map<string, LineCounts>();
  const tokens = raw.split("\0");
  for (let index = 0; index < tokens.length;) {
    const head = tokens[index++];
    const match = /^\s*(-|\d+)\t(-|\d+)\t(.*)$/s.exec(head);
    if (!match) continue;
    let file = match[3];
    // A rename leaves the path empty and lists old and new as the next tokens.
    if (file === "") {
      index += 1;
      file = tokens[index++] ?? "";
    }
    const value = (token: string) => token === "-" ? null : Number(token);
    const additions = value(match[1]);
    const deletions = value(match[2]);
    counts.set(file, additions == null || deletions == null ? NO_COUNTS : { additions, deletions });
  }
  return counts;
}

type ParsedChange = Omit<TaskCommitChange, "additions" | "deletions">;

function parseNameStatus(hash: string, raw: string): ParsedChange[] {
  const tokens = raw.split("\0").filter((token) => token.length > 0);
  const changes: ParsedChange[] = [];
  for (let index = 0; index < tokens.length;) {
    const code = tokens[index++];
    const letter = code.charAt(0);
    if (letter === "R" || letter === "C") {
      const from = tokens[index++];
      const to = tokens[index++];
      // A copy leaves its source in place, so it is an add of the new path.
      changes.push(letter === "R"
        ? { hash, path: to, oldPath: from, status: "R" }
        : { hash, path: to, oldPath: null, status: "A" });
    } else {
      const file = tokens[index++];
      if (letter === "A" || letter === "M" || letter === "D" || letter === "T") {
        changes.push({ hash, path: file, oldPath: null, status: letter });
      }
    }
  }
  return changes;
}

/** Fold per-commit changes (oldest first) into one row per final path. */
export function aggregateTaskFiles(changes: TaskCommitChange[]): TaskCommitFile[] {
  const byPath = new Map<string, { firstPath: string; commits: TaskCommitChange[] }>();
  for (const change of changes) {
    let entry = change.oldPath ? byPath.get(change.oldPath) : undefined;
    if (entry && change.oldPath) byPath.delete(change.oldPath);
    entry ??= byPath.get(change.path);
    if (!entry) entry = { firstPath: change.oldPath ?? change.path, commits: [] };
    entry.commits.push(change);
    byPath.set(change.path, entry);
  }
  return [...byPath.entries()].map(([path, { firstPath, commits }]) => {
    const first = commits[0];
    const last = commits[commits.length - 1];
    const renamed = firstPath !== path;
    const changeKind: TaskCommitFile["changeKind"] = last.status === "D" ? "deleted"
      : first.status === "A" ? "added"
        : renamed ? "renamed" : "modified";
    return {
      path,
      oldPath: renamed && changeKind !== "added" ? firstPath : null,
      changeKind,
      commits,
      includesOtherCommits: false,
      // One commit's counts are the net; a longer span is measured separately.
      ...(commits.length === 1 ? { additions: first.additions, deletions: first.deletions } : NO_COUNTS),
    };
  }).sort((a, b) => a.path.localeCompare(b.path));
}

async function parentOf(cwd: string, hash: string): Promise<string | null> {
  const line = (await gitText(cwd, ["rev-list", "--parents", "-n", "1", hash])).trim();
  return line.split(" ")[1] ?? null;
}

/** For a file several task commits touched: interleaving flag and net counts. */
async function measureSpan(cwd: string, file: TaskCommitFile, taskHashes: Set<string>) {
  if (file.commits.length < 2) return;
  const first = file.commits[0];
  const last = file.commits[file.commits.length - 1];
  const parent = await parentOf(cwd, first.hash);
  const range = parent ? [`${parent}..${last.hash}`] : [last.hash];
  const paths = [...new Set(file.commits.flatMap((change) => [change.path, change.oldPath]).filter(Boolean))] as string[];
  const touched = (await gitText(cwd, ["rev-list", "--no-merges", ...range, "--", ...paths]))
    .split("\n").filter(Boolean);
  file.includesOtherCommits = touched.some((hash) => !taskHashes.has(hash));
  if (!parent) return;
  const net = parseNumstat(await gitText(cwd, ["diff", "--numstat", "-z", "-M", parent, last.hash, "--", ...paths]));
  Object.assign(file, net.get(file.path) ?? NO_COUNTS);
}

/** Every file these commits (newest first) changed, one entry per final path. */
async function commitFiles(cwd: string, newestFirst: string[]): Promise<{ files: TaskCommitFile[]; truncated: boolean }> {
  const changes: TaskCommitChange[] = [];
  for (const hash of [...newestFirst].reverse()) {
    const tree = (format: string) => gitText(cwd, ["diff-tree", "--no-commit-id", "-r", "-M", "--root", "-z", format, hash]);
    const [status, numstat] = await Promise.all([tree("--name-status"), tree("--numstat")]);
    const counts = parseNumstat(numstat);
    for (const change of parseNameStatus(hash, status)) {
      changes.push({ ...change, ...(counts.get(change.path) ?? NO_COUNTS) });
    }
  }
  const all = aggregateTaskFiles(changes);
  const files = all.slice(0, MAX_FILES);
  const hashes = new Set(newestFirst);
  for (const file of files) await measureSpan(cwd, file, hashes);
  return { files, truncated: all.length > MAX_FILES };
}

export const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,64}$/;

/**
 * The files a chosen set of commits (newest first) changed (TASK-3722). A file's changes show
 * as one net diff only when its commits follow each other with nobody else's in
 * between; otherwise each commit's change stands alone, so the diff never holds
 * lines the set did not write.
 */
export async function loadCommitSet(cwd: string, hashes: string[]): Promise<{ commits: Array<Omit<TaskCommit, "pushed">>; files: TaskCommitFile[]; truncated: boolean }> {
  if (!hashes.length || !hashes.every((hash) => COMMIT_HASH_PATTERN.test(hash))) throw new Error("invalid commit hash");
  const output = await gitText(cwd, ["log", "--no-walk=unsorted", "--format=%H%x1f%cI%x1f%s", ...hashes, "--"]);
  const commits = output.split("\n").filter(Boolean).slice(0, MAX_COMMITS).map((line) => {
    const [hash, committedAt, ...subject] = line.split("\x1f");
    return { hash, committedAt, subject: subject.join("\x1f") };
  });
  const { files, truncated } = await commitFiles(cwd, commits.map((commit) => commit.hash));
  const split = await Promise.all(files.map(async (file) => {
    if (file.commits.length < 2 || !file.includesOtherCommits && await follows(cwd, file.commits)) return [file];
    return file.commits.flatMap((change) => aggregateTaskFiles([change]));
  }));
  return { commits, files: split.flat(), truncated: truncated || hashes.length > MAX_COMMITS };
}

async function follows(cwd: string, commits: TaskCommitChange[]): Promise<boolean> {
  return git(cwd, ["merge-base", "--is-ancestor", commits[0].hash, commits.at(-1)!.hash]).then(() => true, () => false);
}

type CacheEntry = { key: string; value: TaskCommitsInRepo };
const cache: CacheEntry[] = [];

export function clearTaskCommitCache() {
  cache.length = 0;
}

export async function loadTaskCommits(
  cwd: string,
  taskRef: string,
  options: { since?: string | null } = {},
): Promise<TaskCommitsInRepo | null> {
  if (!parseTaskRef(taskRef)) throw new Error("invalid task reference");
  const branch = await canonicalBranch(cwd);
  if (!branch) return null;
  const local = `refs/heads/${branch}`;
  const remote = `refs/remotes/origin/${branch}`;
  const hasRemote = await refExists(cwd, remote);
  const canonicalRefs = hasRemote ? [local, remote] : [local];
  const branches = (await taskBranches(cwd, taskRef)).filter((ref) => ref !== local);
  const refs = [...canonicalRefs, ...branches];
  const tips = (await gitText(cwd, ["rev-parse", ...refs])).trim().replace(/\s+/g, ",");
  const key = `${cwd}|${tips}|${taskRef}|${options.since ?? ""}`;
  const hit = cache.find((entry) => entry.key === key);
  if (hit) return hit.value;

  const onCanonical = await logTaskCommits(cwd, canonicalRefs, taskRef, options.since ?? null);
  const canonicalHashes = new Set(onCanonical.map((commit) => commit.hash));
  const landedSubjects = new Set(onCanonical.map((commit) => commit.subject));
  const found = branches.length
    ? (await logTaskCommits(cwd, refs, taskRef, options.since ?? null)).filter((commit) =>
      canonicalHashes.has(commit.hash) || !landedSubjects.has(commit.subject))
    : onCanonical;
  const truncated = found.length > MAX_COMMITS;
  const kept = found.slice(0, MAX_COMMITS);
  const pushed = hasRemote
    ? new Set((await logTaskCommits(cwd, [remote], taskRef, options.since ?? null)).map((c) => c.hash))
    : new Set<string>();
  const commits: TaskCommit[] = kept.map((commit) => ({ ...commit, pushed: pushed.has(commit.hash) }));
  const { files, truncated: filesTruncated } = await commitFiles(cwd, commits.map((commit) => commit.hash));
  const value: TaskCommitsInRepo = { branch, commits, files, truncated: truncated || filesTruncated };
  cache.push({ key, value });
  if (cache.length > CACHE_LIMIT) cache.shift();
  return value;
}

async function blobAt(cwd: string, revision: string | null, file: string | null) {
  if (!revision || !file) return { text: "", binary: false, truncated: false };
  const listing = (await gitText(cwd, ["ls-tree", "-z", revision, "--", file]));
  const entry = listing.split("\0").find((line) => line.slice(line.indexOf("\t") + 1) === file);
  const match = entry ? /^\d+ blob ([a-f0-9]{40,64})\t/.exec(entry) : null;
  if (!match) return { text: "", binary: false, truncated: false };
  const size = Number((await gitText(cwd, ["cat-file", "-s", match[1]])).trim());
  if (size > MAX_BYTES) return { text: "", binary: false, truncated: true };
  const bytes = await git(cwd, ["cat-file", "blob", match[1]]);
  if (bytes.subarray(0, 8000).includes(0)) return { text: "", binary: true, truncated: false };
  return { text: bytes.toString("utf8"), binary: false, truncated: false };
}

/**
 * Before/after text for one task file: the task's net change by default, or a
 * single task commit's parent → commit when `commit` is given.
 */
export async function loadTaskCommitFileContent(
  cwd: string,
  file: TaskCommitFile,
  commit?: string | null,
): Promise<CommitFileContent> {
  let oldRevision: string | null;
  let oldPath: string | null;
  let newRevision: string | null;
  let newPath: string | null;
  if (commit) {
    const change = file.commits.find((item) => item.hash === commit || item.hash.startsWith(commit));
    if (!change) throw new Error("commit is not one of this file's task commits");
    oldRevision = change.status === "A" ? null : await parentOf(cwd, change.hash);
    oldPath = change.oldPath ?? change.path;
    newRevision = change.status === "D" ? null : change.hash;
    newPath = change.path;
  } else {
    const first = file.commits[0];
    const last = file.commits[file.commits.length - 1];
    oldRevision = file.changeKind === "added" ? null : await parentOf(cwd, first.hash);
    oldPath = first.oldPath ?? first.path;
    newRevision = file.changeKind === "deleted" ? null : last.hash;
    newPath = last.path;
  }
  const [before, after] = await Promise.all([blobAt(cwd, oldRevision, oldPath), blobAt(cwd, newRevision, newPath)]);
  return {
    oldText: before.text,
    newText: after.text,
    binary: before.binary || after.binary,
    truncated: before.truncated || after.truncated,
  };
}

/** Subject → task reference for one commit, for "also edited" rows. */
export async function commitTaskRef(cwd: string, hash: string): Promise<{ hash: string; taskRef: string | null; subject: string } | null> {
  if (!COMMIT_HASH_PATTERN.test(hash)) return null;
  try {
    const line = (await gitText(cwd, ["log", "-1", "--format=%H%x1f%s", hash, "--"])).trim();
    const [full, subject = ""] = line.split("\x1f");
    return { hash: full, taskRef: subjectTaskRef(subject), subject };
  } catch {
    return null;
  }
}
