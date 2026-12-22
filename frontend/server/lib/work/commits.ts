/**
 * A repository's commits as work (TASK-3722): what has not landed on the main
 * branch, what landed there lately, and which release carries it.
 */
import { createHash } from "node:crypto";
import { canonicalBranch, subjectTaskRef } from "../taskCommits";

type Git = (cwd: string, args: string[]) => Promise<{ stdout: string; code: number | null }>;

export type RepoCommit = {
  hash: string;
  subject: string;
  author: string;
  authoredAt: number;
  committedAt: number;
  task: string | null;
  /** On the remote's main branch (landed), or the repository has no remote. */
  pushed: boolean;
  files: Array<{ path: string; added: number; deleted: number }>;
};

export type OpenCommits = {
  /** Branch holding them; null for a detached checkout. */
  branch: string | null;
  /** Checkout (tree id) sitting on them. */
  treeId: string | null;
  commits: RepoCommit[];
};

export type RepoCommits = {
  mainBranch: string | null;
  open: OpenCommits[];
  /** On the local main branch only. */
  unpushed: RepoCommit[];
  landed: Array<RepoCommit & { release: string | null }>;
};

export const LANDED_DAYS = 3;
const SEMVER_TAG = /^v?\d+\.\d+\.\d+$/;
const FORMAT = "--format=%x1e%H%x1f%at%x1f%ct%x1f%an%x1f%S%x1f%s";

async function text(git: Git, cwd: string, args: string[]): Promise<string> {
  const result = await git(cwd, args);
  if (result.code !== 0) throw new Error(`git ${args[0]} failed`);
  return result.stdout;
}

/** Moves whenever any branch, remote branch or tag moves. */
export async function refsKey(git: Git, cwd: string): Promise<string> {
  return text(git, cwd, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/remotes/origin", "refs/tags"]);
}

function parseLog(out: string): Array<RepoCommit & { source: string }> {
  return out.split("\x1e").filter((record) => record.trim()).map((record) => {
    const [head, ...lines] = record.split("\n");
    const [hash, authored, committed, author, source, ...subject] = head.split("\x1f");
    const files = lines.flatMap((line) => {
      const [added, deleted, ...rest] = line.split("\t");
      return rest.length ? [{ path: rest.join("\t"), added: Number(added) || 0, deleted: Number(deleted) || 0 }] : [];
    });
    const title = subject.join("\x1f");
    return {
      hash, author, source, subject: title, files, pushed: false,
      authoredAt: Number(authored) * 1000, committedAt: Number(committed) * 1000, task: subjectTaskRef(title),
    };
  });
}

function withoutSource({ hash, subject, author, authoredAt, committedAt, task, pushed, files }: RepoCommit): RepoCommit {
  return { hash, subject, author, authoredAt, committedAt, task, pushed, files };
}

/** Commits never change, so each one's lines are read once. */
const changedLines = new Map<string, string>();
const SHOW_BATCH = 100;

/**
 * A fingerprint of the lines each commit adds and removes, without their
 * position or surroundings: a cherry-pick keeps it, an amended commit does not.
 */
async function readChangedLines(git: Git, cwd: string, hashes: string[]): Promise<void> {
  const missing = hashes.filter((hash) => !changedLines.has(hash));
  const batches = Array.from({ length: Math.ceil(missing.length / SHOW_BATCH) }, (_, index) => missing.slice(index * SHOW_BATCH, (index + 1) * SHOW_BATCH));
  for (let batch = batches.shift(); batch; batch = batches.shift()) {
    const result = await git(cwd, [
      "show", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--full-index", "-U0", "--format=%x1e%H", ...batch, "--",
    ]);
    if (result.code !== 0) {
      // Too much output at once. A commit that cannot be read alone matches nothing, so it stays listed.
      const half = Math.ceil(batch.length / 2);
      if (batch.length > 1) batches.unshift(batch.slice(0, half), batch.slice(half));
      continue;
    }
    const out = result.stdout;
    let hash = "";
    let sum = createHash("sha1");
    let blobs = "";
    let inHunk = false;
    const finish = () => { if (hash) changedLines.set(hash, sum.digest("hex")); };
    for (const line of out.split("\n")) {
      if (!line) continue;
      if (line.startsWith("\x1e")) {
        finish();
        hash = line.slice(1);
        sum = createHash("sha1");
        inHunk = false;
        continue;
      }
      if (line.startsWith("diff --git ")) inHunk = false;
      else if (line.startsWith("@@")) { inHunk = true; continue; }
      else if (!inHunk && line.startsWith("index ")) { blobs = line; continue; }
      // A binary file has no lines: its new content is what counts.
      sum.update(!inHunk && line.startsWith("Binary files ") ? blobs.split("..")[1] ?? line : line).update("\n");
    }
    finish();
  }
}

/**
 * An integrated commit is usually a cherry-pick: new hash, same author time and
 * subject. An amended commit keeps both too, so they only pick what to compare.
 */
const landingKey = (commit: Pick<RepoCommit, "authoredAt" | "subject">) => `${commit.authoredAt}\x1f${commit.subject}`;

export async function readRepoCommits(
  git: Git,
  cwd: string,
  checkouts: ReadonlyArray<{ id: string; branch: string | null; head: string | null }>,
  now = Date.now(),
): Promise<RepoCommits> {
  const refs = new Set((await text(git, cwd, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"])).split("\n").filter(Boolean));
  const mainBranch = await canonicalBranch(cwd) ?? checkouts[0]?.branch ?? null;
  const local = `refs/heads/${mainBranch}`;
  const remote = `refs/remotes/origin/${mainBranch}`;
  const landedRefs = [local, remote].filter((ref) => refs.has(ref));
  if (!mainBranch || !landedRefs.length) return { mainBranch, open: [], unpushed: [], landed: [] };

  const detached = checkouts.filter((checkout) => !checkout.branch && checkout.head).map((checkout) => checkout.head!);
  const openLog = parseLog(await text(git, cwd, [
    "log", "--no-merges", "--no-renames", "--numstat", "--source", FORMAT, "--branches", ...detached, "--not", ...landedRefs, "--",
  ]));
  const openKeys = new Map<string, Set<string>>();
  for (const commit of openLog) openKeys.set(landingKey(commit), (openKeys.get(landingKey(commit)) ?? new Set()).add(commit.hash));
  const landedByKey = new Map<string, string[]>();
  if (openLog.length) {
    for (const line of (await text(git, cwd, ["log", "--no-merges", "--format=%H%x1f%at%x1f%s", ...landedRefs, "--"])).split("\n")) {
      const [hash, at, ...subject] = line.split("\x1f");
      const key = landingKey({ authoredAt: Number(at) * 1000, subject: subject.join("\x1f") });
      if (hash && openKeys.has(key)) landedByKey.set(key, [...landedByKey.get(key) ?? [], hash]);
    }
  }
  await readChangedLines(git, cwd, [...openKeys].flatMap(([key, hashes]) => {
    const landed = landedByKey.get(key) ?? [];
    return landed.length || hashes.size > 1 ? [...hashes, ...landed] : [];
  }));
  const landedCopies = new Set([...landedByKey].flatMap(([key, hashes]) => hashes.map((hash) => `${key}\x1f${changedLines.get(hash)}`)));
  // A commit on several branches (a stack, a backup branch) is one piece of work.
  const seen = new Set<string>();
  const byBranch = new Map<string, OpenCommits>();
  const onCheckout = new Map(checkouts.map((checkout) => [checkout.branch ? `refs/heads/${checkout.branch}` : checkout.head, checkout.id]));
  // Prefer the branch someone has checked out as a commit's home.
  const ordered = [...openLog].sort((a, b) => Number(onCheckout.has(b.source)) - Number(onCheckout.has(a.source)));
  for (const { source, ...commit } of ordered) {
    const key = `${landingKey(commit)}\x1f${changedLines.get(commit.hash) ?? commit.hash}`;
    if (landedCopies.has(key) || seen.has(key)) continue;
    seen.add(key);
    const branch = source.startsWith("refs/heads/") ? source.slice("refs/heads/".length) : null;
    const group = byBranch.get(source) ?? { branch, treeId: onCheckout.get(source) ?? null, commits: [] };
    group.commits.push(commit);
    byBranch.set(source, group);
  }
  const open: OpenCommits[] = [];
  for (const [source, group] of byBranch) {
    // Squashed on landing: every file it touched already reads the same on the main branch.
    const paths = [...new Set(group.commits.flatMap((commit) => commit.files.map((file) => file.path)))];
    if (paths.length && paths.length <= 200) {
      const same = await git(cwd, ["--literal-pathspecs", "diff", "--quiet", landedRefs.at(-1)!, source, "--", ...paths]);
      if (same.code === 0) continue;
    }
    group.commits.sort((a, b) => b.committedAt - a.committedAt);
    open.push(group);
  }

  const hasRemote = refs.has(remote);
  const unpushed = hasRemote && refs.has(local)
    ? parseLog(await text(git, cwd, ["log", "--no-merges", "--no-renames", "--numstat", "--source", FORMAT, local, "--not", remote, "--"]))
    : [];
  const waiting = new Set(unpushed.map((commit) => commit.hash));
  const recent = parseLog(await text(git, cwd, [
    "log", "--no-merges", "--no-renames", "--numstat", "--source", FORMAT, `--since=${Math.floor(now / 1000) - LANDED_DAYS * 86_400}`, ...landedRefs, "--",
  ])).filter((commit) => !waiting.has(commit.hash));
  const releases = recent.length ? await releaseByCommit(git, cwd, now) : new Map<string, string>();
  return {
    mainBranch,
    open,
    unpushed: unpushed.map(withoutSource),
    landed: recent.map((commit) => ({ ...withoutSource(commit), pushed: true, release: releases.get(commit.hash) ?? null })),
  };
}

/** The first version tag that contains each recent commit. */
async function releaseByCommit(git: Git, cwd: string, now: number): Promise<Map<string, string>> {
  const since = Math.floor(now / 1000) - LANDED_DAYS * 86_400;
  const tags = (await text(git, cwd, ["for-each-ref", "--sort=creatordate", "--format=%(refname:short)%09%(creatordate:unix)", "refs/tags"]))
    .split("\n").map((line) => line.split("\t"))
    .filter(([name, at]) => SEMVER_TAG.test(name) && Number(at) >= since);
  const found = new Map<string, string>();
  for (const [tag] of tags) {
    for (const hash of (await text(git, cwd, ["rev-list", `--since=${since}`, `refs/tags/${tag}`, "--"])).split("\n")) {
      if (hash && !found.has(hash)) found.set(hash, tag);
    }
  }
  return found;
}
