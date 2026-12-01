/** TASK-885: bounded, read-only proof that a captured snapshot reached Git.
 * No command-output parsing, repository-name guessing, index writes, or push claims.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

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
};
export type CommitEvidence = {
  state: "committed" | "pending" | "unknown" | "not_applicable";
  reason: string;
  repo_id?: string;
  repo_path?: string;
  commit_hash?: string;
  checked_head?: string;
};
export type EvidenceRepo = { id: string; abs: string; captureRoots: string[] };
const MAX_BYTES = 1_048_576;
const MAX_COMMITS = 100;
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function git(cwd: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile("git", ["-c", "safe.directory=*", "--literal-pathspecs", ...args], {
      cwd, encoding: "buffer", timeout: 2500, maxBuffer: MAX_BYTES + 4096,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_REPLACE_OBJECTS: "1" },
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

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
  return unique.length === 1 ? unique[0] : null;
}

async function blobHash(repo: string, revision: string, file: string): Promise<string | null> {
  // ls-tree distinguishes a proved absent path from a failed Git read.
  const listing = (await git(repo, ["ls-tree", "-z", revision, "--", file])).toString();
  if (!listing) return null;
  const entries = listing.split("\0").filter(Boolean);
  const entry = entries.find((line) => line.slice(line.indexOf("\t") + 1) === file);
  if (!entry) throw new Error("non-file tree entry");
  const match = /^(100644|100755) blob ([a-f0-9]{40,64})\t/.exec(entry);
  if (!match) throw new Error("unsupported file mode");
  const content = await git(repo, ["cat-file", "blob", match[2]]);
  if (content.length > MAX_BYTES) throw new Error("blob exceeds verification bound");
  return sha(content);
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

export async function verifySnapshot(file: SnapshotEvidenceInput, repos: EvidenceRepo[]): Promise<CommitEvidence> {
  if (file.in_repo === false) return { state: "not_applicable", reason: "outside_git" };
  const bound = bindSnapshot(file, repos);
  if (!bound) return { state: "unknown", reason: "repository_identity_unavailable" };
  const { repo, relative, oldPath } = bound;
  const unknown: CommitEvidence = { state: "unknown", reason: "repository_evidence_unavailable", repo_id: repo.id, repo_path: relative };
  if (file.binary || file.truncated) return { ...unknown, reason: "incomplete_snapshot" };
  const deleted = file.change_kind === "deleted";
  if (!(deleted ? file.before_sha256 : file.after_sha256) || !Number.isFinite(Date.parse(file.created_at))) {
    return { ...unknown, reason: "snapshot_evidence_missing" };
  }
  try {
    const root = await fs.realpath(repo.abs);
    const top = (await git(root, ["rev-parse", "--show-toplevel"])).toString().trim();
    if (await fs.realpath(top) !== root) return { ...unknown, reason: "repository_root_mismatch" };
    const head = (await git(root, ["rev-parse", "--verify", "HEAD"])).toString().trim();
    unknown.checked_head = head;
    const start = Math.floor(Date.parse(file.created_at) / 1000);
    // First-parent transitions avoid attributing a snapshot to an unmerged branch.
    // Timestamp filtering is also checked explicitly below (not just Git's traversal).
    const log = (await git(root, ["log", "--first-parent", `--max-count=${MAX_COMMITS + 1}`,
      `--since=@${start}`, "--format=%H %ct %P", head, "--", relative, ...(oldPath ? [oldPath] : [])])).toString().trim();
    const commits = log ? log.split("\n") : [];
    const deadline = Date.now() + 6000;
    const cache = new Map<string, Promise<string | null>>();
    const at = (revision: string, name: string) => {
      if (Date.now() > deadline) throw new Error("verification deadline exceeded");
      const key = `${revision}:${name}`;
      if (!cache.has(key)) cache.set(key, blobHash(root, revision, name));
      return cache.get(key)!;
    };
    const wanted = deleted ? null : file.after_sha256!;
    for (const line of commits.slice(0, MAX_COMMITS).reverse()) {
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
      return { ...unknown, state: "committed", reason: "snapshot_in_commit", commit_hash: commit };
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
      return { ...unknown, reason: "rename_not_verified" };
    }
    // Dirty matching bytes prove pending content. Clean/reverted/discarded scope is
    // UNKNOWN, not committed. Missing/truncated history also remains unknown.
    if (current === wanted && current !== headHash && (!deleted || headHash === file.before_sha256)) {
      return { ...unknown, state: "pending", reason: "snapshot_in_worktree_not_head" };
    }
    return { ...unknown, reason: commits.length > MAX_COMMITS ? "history_bound_exceeded" : "snapshot_not_verified" };
  } catch {
    return unknown;
  }
}

export async function verifySnapshots(files: SnapshotEvidenceInput[], repos: EvidenceRepo[]) {
  const output: Record<string, CommitEvidence> = {};
  // Bounded concurrency + total batch deadline. No Git writes, even on failure.
  let next = 0;
  const deadline = Date.now() + 8000;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (next < files.length) {
      const file = files[next++];
      output[file.id] = Date.now() < deadline
        ? await verifySnapshot(file, repos)
        : { state: "unknown", reason: "verification_budget_exceeded" };
    }
  }));
  return output;
}
