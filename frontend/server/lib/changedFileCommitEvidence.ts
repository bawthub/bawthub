/** TASK-885: bounded, read-only proof that a captured snapshot reached Git.
 * No command-output parsing, repository-name guessing, index writes, or push claims.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { readGit } from "./git";
import { openWorktree } from "./repoWorktrees";

export type SnapshotEvidenceInput = {
  id: string;
  path: string;
  old_path?: string | null;
  created_at: string;
  change_kind: string;
  before_sha256?: string | null;
  after_sha256?: string | null;
  binary?: boolean;
  truncated?: boolean;
  in_repo?: boolean | null;
  /** HEAD of the checkout when the snapshot was taken. */
  git_head_sha?: string | null;
};
export type CommitEvidence = {
  // "cleared": the workspace that held the edit is gone (or was a container-
  // private scratch path nothing can verify), so nothing is left to commit.
  state: "committed" | "pending" | "unknown" | "not_applicable" | "cleared";
  reason: string;
  repo_id?: string;
  repo_path?: string;
  commit_hash?: string;
  checked_head?: string;
};
/** worktreeName/worktreeRoots/worktreesAbs bind `<root>/.wt-<name>-*` task worktrees to this repo. */
export type EvidenceRepo = {
  id: string; abs: string; captureRoots: string[];
  worktreeName?: string; worktreeRoots?: string[]; worktreesAbs?: string;
};
const SCRATCH_ROOTS = ["/tmp/", "/var/tmp/"];
const MAX_BYTES = 1_048_576;
const MAX_COMMITS = 100;
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

const git = (cwd: string, args: string[]) => readGit(cwd, args, { timeout: 2500, maxBuffer: MAX_BYTES + 4096 });

/** Match complete configured mount roots, never a basename or suffix. */
export function bindSnapshot(file: SnapshotEvidenceInput, repos: EvidenceRepo[]) {
  if ((!file.path.startsWith("/") && !file.path.startsWith("~/")) || file.path.includes("\0")) return null;
  const candidates = repos.flatMap((repo) => repo.captureRoots.flatMap((root) => {
    const prefix = path.posix.normalize(root).replace(/\/$/, "") + "/";
    // Reject traversal instead of normalizing it into an authorized path.
    if (file.path.split("/").includes("..") || !file.path.startsWith(prefix)) return [];
    const relative = file.path.slice(prefix.length);
    if (!relative || relative.split("/").includes(".git")) return [];
    let oldPath: string | undefined;
    if (file.old_path) {
      if (!file.old_path.startsWith(prefix) || file.old_path.split("/").includes("..")) return [];
      oldPath = file.old_path.slice(prefix.length);
      if (!oldPath || oldPath.split("/").includes(".git")) return [];
    }
    return [{ repo, relative, oldPath }];
  }));
  const unique = [...new Map(candidates.map((item) => [
    `${item.repo.id}:${item.relative}:${item.oldPath ?? ""}`, item,
  ])).values()];
  if (unique.length) return unique.length === 1 ? unique[0] : null;
  return bindWorktreeSnapshot(file, repos);
}

/** Task worktree `<root>/.wt-<repo>-<bot>-TASK-N/<relative>` → its tracked repo. */
function bindWorktreeSnapshot(file: SnapshotEvidenceInput, repos: EvidenceRepo[]) {
  if (file.old_path || file.path.split("/").includes("..")) return null;
  const candidates = repos.flatMap((repo) => !repo.worktreeName || !repo.worktreesAbs ? [] : (repo.worktreeRoots ?? []).flatMap((root) => {
    const prefix = path.posix.normalize(root).replace(/\/$/, "") + "/";
    if (!file.path.startsWith(`${prefix}.wt-${repo.worktreeName}-`)) return [];
    const [dir, ...rest] = file.path.slice(prefix.length).split("/");
    const relative = rest.join("/");
    if (!relative || rest.includes(".git")) return [];
    return [{ repo, relative, oldPath: undefined, worktree: path.join(repo.worktreesAbs!, dir) }];
  }));
  // `.wt-llm-` also prefixes `.wt-llm-bawt-`: the longest repo name wins.
  const longest = Math.max(0, ...candidates.map((item) => item.repo.worktreeName!.length));
  const best = [...new Map(candidates.filter((item) => item.repo.worktreeName!.length === longest)
    .map((item) => [`${item.repo.id}:${item.worktree}:${item.relative}`, item])).values()];
  return best.length === 1 ? best[0] : null;
}

async function missing(target: string): Promise<boolean> {
  try { await fs.stat(target); return false; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

/**
 * Git answers shared by one batch: its files mostly sit in the same few
 * repositories and commits. Every key names an exact commit, or a HEAD read once.
 */
type Shared = <T>(key: string, read: () => Promise<T>) => Promise<T>;
function shareAnswers(): Shared {
  const answers = new Map<string, Promise<unknown>>();
  return <T>(key: string, read: () => Promise<T>) => {
    const kept = answers.get(key);
    if (kept) return kept as Promise<T>;
    const answer = read();
    answers.set(key, answer);
    answer.catch(() => answers.delete(key)); // a failed read is tried again
    return answer;
  };
}

/** What one commit holds at a path: Git's mode and object id, or null when the path is absent. */
type TreeEntry = { mode: string; object: string } | null;

async function treeEntry(repo: string, revision: string, file: string): Promise<TreeEntry> {
  // ls-tree distinguishes a proved absent path from a failed Git read.
  const listing = (await git(repo, ["ls-tree", "-z", revision, "--", file])).toString();
  if (!listing) return null;
  const entries = listing.split("\0").filter(Boolean);
  const entry = entries.find((line) => line.slice(line.indexOf("\t") + 1) === file);
  const match = entry && /^(\d+) \w+ ([a-f0-9]{40,64})\t/.exec(entry);
  if (!match) throw new Error("non-file tree entry");
  return { mode: match[1], object: match[2] };
}

const entryKey = (repo: string, revision: string, file: string) => `entry:${repo}:${revision}:${file}`;

/**
 * Newest-first `<commit> <time> <parents>` lines of the first-parent commits that
 * touched `files`. The same read says what each commit changed a file from and
 * to, which is kept so those commits need no ls-tree of their own.
 */
async function readHistory(repo: string, tip: string, since: number, files: string[], shared: Shared): Promise<string[]> {
  const log = (await git(repo, ["log", "--first-parent", "--diff-merges=first-parent", `--max-count=${MAX_COMMITS + 1}`,
    `--since=@${since}`, "--raw", "--no-abbrev", "--no-renames", "--format=%x00%H %ct %P", tip, "--", ...files])).toString();
  return log.split("\0").slice(1).map((record) => {
    const [line, ...changes] = record.split("\n");
    const [commit, , parent] = line.split(" ");
    for (const change of changes) {
      const match = /^:(\d{6}) (\d{6}) ([a-f0-9]+) ([a-f0-9]+) [A-Z]\t(.+)$/.exec(change);
      if (!match || !files.includes(match[5])) continue;
      const entry = (mode: string, object: string): TreeEntry => mode === "000000" ? null : { mode, object };
      if (parent) void shared(entryKey(repo, parent, match[5]), async () => entry(match[1], match[3]));
      void shared(entryKey(repo, commit, match[5]), async () => entry(match[2], match[4]));
    }
    return line;
  });
}

async function blobHash(repo: string, revision: string, file: string, shared: Shared): Promise<string | null> {
  const entry = await shared(entryKey(repo, revision, file), () => treeEntry(repo, revision, file));
  if (!entry) return null;
  if (entry.mode !== "100644" && entry.mode !== "100755") throw new Error("unsupported file mode");
  // The same content sits in many commits; one read answers for all of them.
  return shared(`content:${repo}:${entry.object}`, async () => {
    const content = await git(repo, ["cat-file", "blob", entry.object]);
    if (content.length > MAX_BYTES) throw new Error("blob exceeds verification bound");
    return sha(content);
  });
}

async function worktreeHash(repo: string, file: string): Promise<string | null> {
  const absolute = path.join(repo, file);
  try {
    const real = await fs.realpath(absolute);
    if (!real.startsWith(repo + path.sep)) throw new Error("path outside repository");
    const stat = await fs.lstat(absolute);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) throw new Error("unsupported file");
    return sha(await fs.readFile(absolute));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function verifySnapshot(file: SnapshotEvidenceInput, repos: EvidenceRepo[], shared = shareAnswers(),
  /** Oldest snapshot of this path in the batch, in seconds: one history read covers them all. */
  since = Math.floor(Date.parse(file.created_at) / 1000)): Promise<CommitEvidence> {
  if (file.in_repo === false) return { state: "not_applicable", reason: "outside_git" };
  const bound = bindSnapshot(file, repos);
  if (!bound) {
    // Container-private scratch clones are visible to no service and are gone
    // with their container; they can never be verified or committed from here.
    return SCRATCH_ROOTS.some((root) => file.path.startsWith(root))
      ? { state: "cleared", reason: "scratch_path" }
      : { state: "unknown", reason: "repository_identity_unavailable" };
  }
  const { repo, relative, oldPath } = bound;
  const worktree: string | undefined = "worktree" in bound ? bound.worktree as string : undefined;
  const unknown: CommitEvidence = { state: "unknown", reason: "repository_evidence_unavailable", repo_id: repo.id, repo_path: relative };
  if (file.binary || file.truncated) return { ...unknown, reason: "incomplete_snapshot" };
  const deleted = file.change_kind === "deleted";
  if (!(deleted ? file.before_sha256 : file.after_sha256) || !Number.isFinite(Date.parse(file.created_at))) {
    return { ...unknown, reason: "snapshot_evidence_missing" };
  }
  try {
    const root = await fs.realpath(repo.abs);
    const top = await shared(`top:${root}`, async () => (await git(root, ["rev-parse", "--show-toplevel"])).toString().trim());
    if (await fs.realpath(top) !== root) return { ...unknown, reason: "repository_root_mismatch" };
    const head = await shared(`head:${root}`, async () => (await git(root, ["rev-parse", "--verify", "HEAD"])).toString().trim());
    unknown.checked_head = head;
    const start = Math.floor(Date.parse(file.created_at) / 1000);
    // First-parent transitions avoid attributing a snapshot to an unmerged branch.
    // Timestamp filtering is also checked explicitly below (not just Git's traversal).
    const history = async (tip: string) => {
      const files = [relative, ...(oldPath ? [oldPath] : [])];
      const lines = await shared(`log:${root}:${tip}:${since}:${files.join("\0")}`, () => readHistory(root, tip, since, files, shared));
      return lines.filter((line) => Number(line.split(" ")[1]) >= start);
    };
    const commits = await history(head);
    const deadline = Date.now() + 6000;
    const at = (revision: string, name: string) => {
      if (Date.now() > deadline) throw new Error("verification deadline exceeded");
      return shared(`blob:${root}:${revision}:${name}`, () => blobHash(root, revision, name, shared));
    };
    const wanted = deleted ? null : file.after_sha256!;
    const findCommit = async (lines: string[]) => {
    for (const line of lines.slice(0, MAX_COMMITS).reverse()) {
      const [commit, timestamp, parent] = line.split(" ");
      // Git timestamps have only second precision. A same-second commit cannot
      // prove it followed this snapshot; conservatively leave that case unknown.
      if (Number(timestamp) * 1000 < Date.parse(file.created_at)) continue;
      const after = await at(commit, relative);
      if (after !== wanted) continue;
      const before = parent ? await at(parent, oldPath ?? relative) : null;
      if (deleted && before !== file.before_sha256) continue;
      if (!deleted && !oldPath && before === after) continue;
      if (oldPath && (before !== file.before_sha256 || await at(commit, oldPath) !== null)) continue;
      return commit;
    }
    return null;
    };
    // A snapshot can be recorded after its commit (a command that commits, or a
    // checkout moved to an existing commit). If the commit it was recorded on
    // already holds exactly these bytes, nothing was uncommitted. That commit must
    // still be on a branch: a reset or amend can leave the bytes uncommitted again.
    const recordedInCommit = async (tip: string): Promise<CommitEvidence | null> => {
      const recorded = await headWhenRecorded(tip);
      if (!recorded) return null;
      try {
        if (await at(recorded, relative) !== wanted) return null;
        if (oldPath && await at(recorded, oldPath) !== null) return null;
        const branch = await shared(`branch:${root}:${recorded}`, () =>
          git(root, ["for-each-ref", "--count=1", `--contains=${recorded}`, "refs/heads", "refs/remotes"]));
        if (!branch.length) return null;
        const commit = (await git(root, ["log", "-1", "--format=%H", recorded, "--", relative])).toString().trim();
        return commit ? { ...unknown, state: "committed", reason: "snapshot_in_recorded_head", commit_hash: commit } : null;
      } catch {
        return null; // the recorded commit is gone or unreadable: no proof
      }
    };
    // git_head_sha can be older than the commit when one turn edits and commits,
    // so take the commit `tip` was really on when the snapshot was recorded.
    // Looking at that one only, not at each commit since, keeps bytes that were
    // committed, replaced and then put back uncommitted from counting.
    const headWhenRecorded = async (tip: string) => {
      const recorded = file.git_head_sha;
      if (!recorded || !/^[a-f0-9]{40,64}$/.test(recorded)) return null;
      try {
        await shared(`ancestor:${root}:${recorded}:${tip}`, () => git(root, ["merge-base", "--is-ancestor", recorded, tip]));
        return (await git(root, ["log", "--first-parent", "-1", `--until=@${start}`, "--format=%H", `${recorded}..${tip}`]))
          .toString().trim() || recorded;
      } catch {
        return recorded; // the checkout has moved to another branch since
      }
    };
    const landed = await findCommit(commits);
    if (landed) return { ...unknown, state: "committed", reason: "snapshot_in_commit", commit_hash: landed };
    if (worktree) {
      // Not on the canonical branch. A removed worktree means the edit was
      // discarded (or landed under different bytes): nothing left to commit.
      if (!await missing(repo.worktreesAbs!) && await missing(worktree)) {
        return { ...unknown, state: "cleared", reason: "workspace_removed" };
      }
      // A live task worktree shares the object store: its branch commits prove
      // the edit was committed there even before that branch reaches canonical.
      let tip = "";
      if (!await missing(worktree)) {
        // Its `.git` file can name a path only the bots' container has.
        const checkout = await openWorktree(root, worktree);
        tip = checkout ? await shared(`head:${checkout}`, () => git(checkout, ["rev-parse", "--verify", "HEAD"])
          .then((out) => out.toString().trim(), () => "")) : "";
        const branchCommit = /^[a-f0-9]{40,64}$/.test(tip) ? await findCommit(await history(tip)) : null;
        if (branchCommit) {
          return { ...unknown, state: "committed", reason: "snapshot_in_worktree_branch", commit_hash: branchCommit };
        }
      }
      return await recordedInCommit(tip) ?? { ...unknown, reason: "snapshot_not_verified" };
    }
    const current = await worktreeHash(root, relative);
    const headHash = await at(head, relative);
    if (oldPath) {
      // An uncommitted rename needs both sides too; a new copy is not a rename.
      const oldCurrent = await worktreeHash(root, oldPath);
      const oldHead = await at(head, oldPath);
      if (current === wanted && headHash === null && oldCurrent === null && oldHead === file.before_sha256) {
        return { ...unknown, state: "pending", reason: "rename_in_worktree_not_head" };
      }
      return await recordedInCommit(head) ?? { ...unknown, reason: "rename_not_verified" };
    }
    // Dirty matching bytes prove pending content. Clean/reverted/discarded scope is
    // UNKNOWN, not committed. Missing/truncated history also remains unknown.
    if (current === wanted && current !== headHash && (!deleted || headHash === file.before_sha256)) {
      return { ...unknown, state: "pending", reason: "snapshot_in_worktree_not_head" };
    }
    return await recordedInCommit(head) ?? { ...unknown, reason: commits.length > MAX_COMMITS ? "history_bound_exceeded" : "snapshot_not_verified" };
  } catch {
    return unknown;
  }
}

export async function verifySnapshots(files: SnapshotEvidenceInput[], repos: EvidenceRepo[]) {
  const output: Record<string, CommitEvidence> = {};
  // Bounded concurrency + total batch deadline. No Git writes, even on failure.
  let next = 0;
  const deadline = Date.now() + 8000;
  const shared = shareAnswers();
  const oldest = new Map<string, number>();
  for (const file of files) {
    const at = Math.floor(Date.parse(file.created_at) / 1000);
    if (Number.isFinite(at)) oldest.set(file.path, Math.min(at, oldest.get(file.path) ?? at));
  }
  await Promise.all(Array.from({ length: 16 }, async () => {
    while (next < files.length) {
      const file = files[next++];
      output[file.id] = Date.now() < deadline
        ? await verifySnapshot(file, repos, shared, oldest.get(file.path))
        : { state: "unknown", reason: "verification_budget_exceeded" };
    }
  }));
  return output;
}
