import path from "node:path";
import { Hono, type Context } from "hono";
import { prisma } from "../lib/prisma";
import { resolveLlmUrl } from "../lib/llmUrl";
import { resolveTaskAssociationsBatch, type TaskAssociationResolution } from "../lib/taskConversationStore";
import { workspaceLineChanges } from "../lib/workspaceDiffChanges";
import type { AppEnv } from "../lib/env";
import {
  loadRepoDiff,
  StaleRepoDiffError,
  UnsupportedRepoDiffError,
  loadRepoStatus,
  repoAbsPath,
  repoWorktrees,
  runGit,
  toHostPath,
  worktreeAheadBehind,
  workspaceStatusFingerprint,
  type RepoDiffData,
} from "./repos";
import { boundUser } from "../lib/identity/requestUser";
import { mapLimit } from "../lib/mapLimit";
import { activeScans, beginScan, onScanChange, type ScanTracker } from "../lib/workspaceScanProgress";
import { gitExpandDir, gitWatchDirs, watchDirectory, WorkspaceWatcher } from "../lib/workspaceWatcher";
import { listWorkspaceTrees, workspaceCheapFingerprint } from "./repos-workspace-fingerprint";

const MAX_WORKSPACE_FILES = 200;
/** Parallel `git status` runs per repo's worktrees. */
const WORKTREE_STATUS_CONCURRENCY = 8;
/** Parallel per-file diff reads while building provenance input. */
const PROVENANCE_DIFF_CONCURRENCY = 8;
/** A finished status scan is reused this long, so status + provenance share one scan. */
const STATUS_REUSE_MS = 3000;
const DEFAULT_LOOKBACK_HOURS = 48;

/**
 * Absolute path each scanned entry was read from. Server-only (never in the
 * JSON); entries are shared by the cached scan and every caller's copy.
 */
const scannedAbs = new WeakMap<WorkspaceRepoStatus, string>();

export type WorkspaceRepoStatus = {
  repo: { id: string; name: string; path: string };
  /** "worktree": a discovered linked worktree of `parentId`, read-only (TASK-1837). */
  kind: "repo" | "worktree";
  parentId: string | null;
  owner: string | null;
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: Array<{
    repoId: string;
    repoKey: string;
    repoName: string;
    repoPath: string;
    /** Real host directory of the repo (bind-mount source); null if unknown. */
    repoHostPath: string | null;
    path: string;
    origPath?: string;
    status: string;
    staged: boolean;
    submodule: boolean;
    added: number | null;
    deleted: number | null;
    /** True for worktree files: no commit/decision actions in v1. */
    readOnly: boolean;
  }>;
};

export type WorkspaceStatusResponse = {
  fingerprint: string;
  generatedAt: string;
  repos: WorkspaceRepoStatus[];
  totalFiles: number;
  truncated: boolean;
  warnings: string[];
};

type UpstreamCandidate = {
  turn_id: string;
  trigger_message_id: string | null;
  bot_id: string | null;
  session_id?: string | null;
  created_at: string;
  confidence: "exact" | "strong" | "partial" | "probable";
  matched_changes: number;
  dirty_changes: number;
  candidate_changes: number;
  dirty_coverage: number;
  candidate_coverage: number;
  dirty_hunks: number[];
  exact_transition: boolean;
  final_snapshot: boolean;
  source_tool_call_ids: string[];
  prompt: string | null;
  truncated: boolean;
};

type UpstreamProvenance = {
  generated_at: string;
  status_fingerprint: string;
  lookback_hours: number;
  files: Array<{
    repo_id: string;
    repo_key: string;
    path: string;
    staged: boolean;
    ownership: "owned" | "shared" | "unattributed";
    candidates: UpstreamCandidate[];
    unmatched_changes: number;
  }>;
  turns: Array<{
    turn_id: string;
    trigger_message_id: string | null;
    bot_id: string | null;
    /** Conversation session (via the trigger message); absent on older backends. */
    session_id?: string | null;
    created_at: string;
    prompt: string | null;
  }>;
  warnings: string[];
  truncated: boolean;
};

let statusInFlight: Promise<WorkspaceStatusResponse> | null = null;
let statusFollowUp: Promise<WorkspaceStatusResponse> | null = null;
let statusCached: { at: number; value: WorkspaceStatusResponse } | null = null;

function startStatusScan(): Promise<WorkspaceStatusResponse> {
  const scan = scanWorkspaceStatus()
    .then((result) => {
      statusCached = { at: Date.now(), value: result };
      return result;
    })
    .finally(() => {
      if (statusInFlight === scan) statusInFlight = null;
    });
  statusInFlight = scan;
  return scan;
}

/**
 * At most one workspace scan runs at a time.
 *
 * Default callers (the status route) need a scan that started after they
 * asked: arriving mid-scan, they share one follow-up scan that starts when the
 * current one ends, so a change made during a scan is never hidden behind it.
 * `reuseRecent` (provenance) may join the running scan or reuse one that
 * finished in the last few seconds, so the page's status + provenance pair
 * costs one scan. Callers get their own copy of the mutable fields.
 */
export async function loadWorkspaceStatus({ reuseRecent = false } = {}): Promise<WorkspaceStatusResponse> {
  let pending: Promise<WorkspaceStatusResponse>;
  if (reuseRecent && statusCached && Date.now() - statusCached.at < STATUS_REUSE_MS) {
    pending = Promise.resolve(statusCached.value);
  } else if (reuseRecent && statusInFlight) {
    pending = statusInFlight;
  } else if (!statusInFlight) {
    pending = startStatusScan();
  } else {
    pending = statusFollowUp ??= statusInFlight
      .catch(() => undefined)
      .then(() => {
        statusFollowUp = null;
        return startStatusScan();
      });
  }
  const value = await pending;
  return { ...value, warnings: [...value.warnings] };
}

async function scanWorkspaceStatus(): Promise<WorkspaceStatusResponse> {
  const progress = beginScan("status", "Listing worktrees");
  try {
    return await scanWorkspaceStatusWith(progress);
  } finally {
    progress.end();
  }
}

async function scanWorkspaceStatusWith(progress: ScanTracker): Promise<WorkspaceStatusResponse> {
  const tracked = await prisma.trackedRepo.findMany({ orderBy: { createdAt: "asc" } });
  const repos: WorkspaceRepoStatus[] = [];
  const warnings: string[] = [];
  let totalFiles = 0;
  let truncated = false;

  type Target = {
    repo: { id: string; name: string; path: string };
    abs: string;
    kind: "repo" | "worktree";
    parentId: string | null;
    owner: string | null;
    parentUpstream: string | null;
  };

  type RepoStatus = Awaited<ReturnType<typeof loadRepoStatus>>;
  type Loaded = {
    target: Target; status: RepoStatus; repoHostPath: Awaited<ReturnType<typeof toHostPath>>;
    ahead: RepoStatus["ahead"]; behind: RepoStatus["behind"]; upstream: RepoStatus["upstream"];
  };
  const loadTarget = async (target: Target): Promise<Loaded> => {
    const [status, repoHostPath] = await Promise.all([loadRepoStatus(target.abs), toHostPath(target.abs)]);
    let { ahead, behind, upstream } = status;
    if (target.kind === "worktree") {
      const counts = await worktreeAheadBehind(target.abs, status.upstream, target.parentUpstream);
      if (counts) ({ ahead, behind } = counts);
      upstream = counts?.base ?? upstream;
    }
    return { target, status, repoHostPath, ahead, behind, upstream };
  };

  // List every repo's worktrees first so progress has a real total.
  const listed = await Promise.all(tracked.map(async (repo) => {
    const found = await repoAbsPath(repo.id);
    if (!found) return { repo, found, worktrees: [] as Awaited<ReturnType<typeof repoWorktrees>>, error: null };
    try {
      return { repo, found, worktrees: await repoWorktrees(repo, found.abs), error: null };
    } catch (error) {
      return { repo, found, worktrees: [] as Awaited<ReturnType<typeof repoWorktrees>>, error };
    }
  }));
  progress.set({
    phase: "Scanning",
    total: listed.reduce((sum, entry) => sum + (entry.found ? 1 + entry.worktrees.length : 0), 0),
  });

  outer: for (const [repoIndex, { repo, found, worktrees, error: listError }] of listed.entries()) {
    if (!found) {
      warnings.push(`${repo.name}: repository path unavailable`);
      continue;
    }
    const parent: Target = {
      repo: { id: repo.id, name: repo.name, path: repo.path },
      abs: found.abs, kind: "repo", parentId: null, owner: null, parentUpstream: null,
    };
    // The parent first (its upstream is the worktrees' fallback base), then
    // its linked worktrees (TASK-1837) a few at a time: one `git status` per
    // worktree in series took ~18s with ~185 worktrees.
    let results: Array<Loaded | { target: Target; error: unknown }>;
    try {
      if (listError) throw listError;
      progress.set({ label: repo.name });
      const loadedParent = await loadTarget(parent);
      progress.step();
      const worktreeTargets: Target[] = worktrees.map((worktree) => ({
        repo: { id: worktree.id, name: worktree.name, path: worktree.relativePath },
        abs: worktree.abs, kind: "worktree", parentId: repo.id, owner: worktree.owner,
        parentUpstream: loadedParent.status.upstream,
      }));
      const loadedWorktrees = await mapLimit(worktreeTargets, WORKTREE_STATUS_CONCURRENCY, (target) =>
        loadTarget(target)
          .catch((error: unknown) => ({ target, error }))
          .finally(() => progress.step(`${repo.name} · ${path.basename(target.abs)}`)));
      results = [loadedParent, ...loadedWorktrees];
    } catch (error) {
      results = [{ target: parent, error }];
    }

    for (const [index, result] of results.entries()) {
      if ("error" in result) {
        const { error } = result;
        warnings.push(`${result.target.repo.name}: ${error instanceof Error ? error.message : "status unavailable"}`);
        continue;
      }
      const { target, status, repoHostPath, ahead, behind, upstream } = result;
      const remaining = Math.max(0, MAX_WORKSPACE_FILES - totalFiles);
      const selected = status.files.slice(0, remaining);
      if (selected.length < status.files.length) truncated = true;
      totalFiles += selected.length;
      const entry: WorkspaceRepoStatus = {
        repo: target.repo,
        kind: target.kind,
        parentId: target.parentId,
        owner: target.owner,
        branch: status.branch,
        upstream,
        ahead,
        behind,
        files: selected.map((file) => ({
          ...file,
          repoId: target.repo.id,
          repoKey: target.repo.name,
          repoName: target.repo.name,
          repoPath: target.repo.path,
          repoHostPath: target.kind === "worktree" ? target.abs : repoHostPath,
          readOnly: target.kind === "worktree",
        })),
      };
      scannedAbs.set(entry, target.abs);
      repos.push(entry);
      if (totalFiles >= MAX_WORKSPACE_FILES) {
        truncated ||= index < results.length - 1 || repoIndex < tracked.length - 1;
        break outer;
      }
    }
  }

  const fingerprintInput = repos.map((repo) => ({
    repo: repo.repo,
    branch: repo.branch,
    files: repo.files.map((file) => ({
      path: file.path,
      staged: file.staged,
      status: file.status,
      added: file.added,
      deleted: file.deleted,
    })),
  }));
  return {
    fingerprint: workspaceStatusFingerprint(fingerprintInput),
    generatedAt: new Date().toISOString(),
    repos,
    totalFiles,
    truncated,
    warnings,
  };
}

function scopeAssociation(
  resolution: TaskAssociationResolution,
  userId: string,
): TaskAssociationResolution {
  if (resolution.status === "unassociated") return resolution;
  const matches = resolution.matches.filter((match) => match.session.userId === userId);
  const tasks = [...new Map(matches.map((match) => [match.task.id, match.task])).values()]
    .sort((a, b) => a.shortId.localeCompare(b.shortId));
  if (tasks.length === 0) return { status: "unassociated", matches: [] };
  if (tasks.length === 1) return { status: "unique", task: tasks[0], matches };
  return { status: "ambiguous", tasks, matches };
}

function associationFor(
  candidate: UpstreamCandidate,
  associations: Awaited<ReturnType<typeof resolveTaskAssociationsBatch>>,
  userId: string,
): TaskAssociationResolution {
  if (candidate.turn_id && associations.byTurnId[candidate.turn_id]) {
    const byTurn = scopeAssociation(associations.byTurnId[candidate.turn_id], userId);
    if (byTurn.status !== "unassociated") return byTurn;
  }
  const byMessage = candidate.trigger_message_id
    ? associations.byTriggerMessageId[candidate.trigger_message_id]
    : undefined;
  return byMessage ? scopeAssociation(byMessage, userId) : { status: "unassociated", matches: [] };
}

function publicAssociation(resolution: TaskAssociationResolution) {
  if (resolution.status === "unique") {
    return { status: "unique" as const, task: resolution.task };
  }
  if (resolution.status === "ambiguous") {
    return { status: "ambiguous" as const, tasks: resolution.tasks };
  }
  return { status: "unassociated" as const };
}

async function taskMetadata(resolutions: TaskAssociationResolution[]) {
  const ids = [...new Set(resolutions.flatMap((resolution) =>
    resolution.status === "unique" ? [resolution.task.id]
      : resolution.status === "ambiguous" ? resolution.tasks.map((task) => task.id)
        : []
  ))];
  if (!ids.length) return {};
  const tasks = await prisma.agentTask.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      shortId: true,
      title: true,
      status: true,
      agentBotId: true,
      project: { select: { id: true, name: true, color: true } },
    },
  });
  return Object.fromEntries(tasks.map((task) => [task.id, task]));
}

async function provenanceInput(status: WorkspaceStatusResponse, userId: string, progress: ScanTracker) {
  const jobs: Array<{ repo: WorkspaceRepoStatus; abs: string; file: WorkspaceRepoStatus["files"][number] }> = [];
  for (const repo of status.repos) {
    if (!repo.files.length) continue;
    // The scan already resolved every target; re-resolving a worktree id would
    // rediscover all of its parent's worktrees once per entry.
    const abs = scannedAbs.get(repo) ?? (await repoAbsPath(repo.repo.id))?.abs;
    if (!abs) continue;
    for (const file of repo.files) jobs.push({ repo, abs, file });
  }
  progress.set({ phase: "Reading changes", label: "", done: 0, total: jobs.length });
  const read = await mapLimit(jobs, PROVENANCE_DIFF_CONCURRENCY, async ({ repo, abs, file }) => {
    let diff: RepoDiffData;
    try {
      diff = await loadRepoDiff(abs, file.path, file.staged);
    } catch (error) {
      if (error instanceof StaleRepoDiffError) {
        // Committed, staged or reverted since the (briefly reused) status scan,
        // routinely while bots edit. Skip it; the page's next poll rescans.
        status.warnings.push(`${repo.repo.name}/${file.path}: changed during the scan; skipped`);
        progress.step(repo.repo.name);
        return null;
      }
      if (!(error instanceof UnsupportedRepoDiffError)) throw error;
      // Keep the entry visible but do not follow links or invent text ownership.
      // One unsupported path must not discard attribution for the whole workspace.
      diff = { oldText: "", newText: "", binary: true, truncated: true };
      status.warnings.push(`${repo.repo.name}/${file.path}: provenance unavailable for symlink or non-file`);
      status.truncated = true;
    }
    progress.step(repo.repo.name);
    return {
      repo_id: repo.repo.id,
      repo_key: repo.repo.name,
      repo_aliases: [repo.repo.name, repo.repo.path, abs],
      path: file.path,
      staged: file.staged,
      status: file.status,
      old_text: diff.oldText,
      new_text: diff.newText,
      binary: diff.binary,
      truncated: diff.truncated,
      changes: diff.binary ? [] : workspaceLineChanges(diff.oldText, diff.newText),
    };
  });
  return {
    user_id: userId,
    status_fingerprint: status.fingerprint,
    lookback_hours: DEFAULT_LOOKBACK_HOURS,
    files: read.filter((file) => file !== null),
  };
}

export const repoWorkspaceRoutes = new Hono<AppEnv>();

repoWorkspaceRoutes.get("/api/repos/workspace/status", async (c) => {
  return c.json(await loadWorkspaceStatus());
});

/** Cheap change detector for the page's poll: one `git status` per tree, no diffs. */
repoWorkspaceRoutes.get("/api/repos/workspace/fingerprint", async (c) => {
  return c.json(await workspaceCheapFingerprint());
});

/** What the slow Repos scans are doing right now (TASK-2032). */
repoWorkspaceRoutes.get("/api/repos/workspace/progress", (c) => {
  return c.json(progressSnapshot());
});

function progressSnapshot() {
  return { now: new Date().toISOString(), scans: activeScans() };
}

let workspaceWatcher: WorkspaceWatcher | null = null;
const PROGRESS_FRAME_MS = 250;
const HEARTBEAT_MS = 25_000;

/**
 * TASK-2109: the Repos page's live channel. `fingerprint` frames replace the
 * 8s fingerprint poll; `progress` frames (at most one per 250ms) replace the
 * 400ms scan-progress poll.
 */
repoWorkspaceRoutes.get("/api/repos/workspace/events", (c) => {
  workspaceWatcher ??= new WorkspaceWatcher({
    listTrees: listWorkspaceTrees,
    fingerprint: workspaceCheapFingerprint,
    watchDirs: (tree) => gitWatchDirs(tree, runGit),
    expand: (tree, entry) => gitExpandDir(tree, entry, runGit),
    watch: watchDirectory,
    log: (message) => console.warn(message),
  });
  const watcher = workspaceWatcher;
  const encoder = new TextEncoder();
  const cleanups: Array<() => void> = [];
  const cleanup = () => { while (cleanups.length) cleanups.pop()!(); };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          cleanup();
        }
      };
      let progressTimer: ReturnType<typeof setTimeout> | null = null;
      cleanups.push(() => { if (progressTimer) clearTimeout(progressTimer); });
      cleanups.push(onScanChange(() => {
        progressTimer ??= setTimeout(() => {
          progressTimer = null;
          send("progress", progressSnapshot());
        }, PROGRESS_FRAME_MS);
      }));
      const current = watcher.current();
      if (current) send("fingerprint", current);
      send("progress", progressSnapshot());
      cleanups.push(watcher.subscribe((fingerprint) => send("fingerprint", fingerprint)));
      const heartbeat = setInterval(() => {
        try { controller.enqueue(encoder.encode(": keepalive\n\n")); } catch { cleanup(); }
      }, HEARTBEAT_MS);
      cleanups.push(() => clearInterval(heartbeat));
      c.req.raw.signal.addEventListener("abort", () => {
        cleanup();
        try { controller.close(); } catch { /* already closed */ }
      });
    },
    cancel: cleanup,
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
});

repoWorkspaceRoutes.post("/api/repos/workspace/provenance", async (c) => {
  const userId = boundUser(c, c.req.header("x-entity-hint"));
  if (userId instanceof Response) return userId;
  const progress = beginScan("provenance", "Waiting for status");
  try {
    return await provenanceResponse(c, userId, progress);
  } finally {
    progress.end();
  }
});

async function provenanceResponse(c: Context<AppEnv>, userId: string, progress: ScanTracker) {
  const status = await loadWorkspaceStatus({ reuseRecent: true });
  if (status.totalFiles === 0) {
    return c.json({
      generatedAt: new Date().toISOString(),
      statusFingerprint: status.fingerprint,
      files: [],
      turns: [],
      tasks: {},
      warnings: status.warnings,
      truncated: status.truncated,
    });
  }

  try {
    const llmUrl = await resolveLlmUrl();
    const input = await provenanceInput(status, userId, progress);
    progress.set({ phase: "Matching changes to bots", label: "", done: 0, total: 0 });
    const response = await fetch(`${llmUrl}/v1/workspace-provenance`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(30_000),
    });
    const upstream = await response.json() as UpstreamProvenance & { detail?: string };
    if (!response.ok) {
      return c.json({ error: upstream.detail ?? "Provenance backend unavailable" }, 502);
    }
    if (upstream.status_fingerprint !== status.fingerprint) {
      return c.json({ error: "Workspace changed while provenance was loading", code: "STALE_STATUS" }, 409);
    }

    const turnIds = upstream.turns.map((turn) => turn.turn_id);
    const triggerMessageIds = upstream.turns
      .map((turn) => turn.trigger_message_id)
      .filter((value): value is string => Boolean(value));
    const associations = await resolveTaskAssociationsBatch({ turnIds, triggerMessageIds });
    const resolutions = upstream.files.flatMap((file) =>
      file.candidates.map((candidate) => associationFor(candidate, associations, userId))
    );
    const tasks = await taskMetadata(resolutions);

    return c.json({
      generatedAt: upstream.generated_at,
      statusFingerprint: upstream.status_fingerprint,
      files: upstream.files.map((file) => ({
        repoId: file.repo_id,
        repoKey: file.repo_key,
        path: file.path,
        staged: file.staged,
        ownership: file.ownership,
        unmatchedChanges: file.unmatched_changes,
        candidates: file.candidates.map((candidate) => ({
          turnId: candidate.turn_id,
          triggerMessageId: candidate.trigger_message_id,
          botId: candidate.bot_id,
          sessionId: candidate.session_id ?? null,
          createdAt: candidate.created_at,
          confidence: candidate.confidence,
          matchedChanges: candidate.matched_changes,
          dirtyChanges: candidate.dirty_changes,
          candidateChanges: candidate.candidate_changes,
          dirtyCoverage: candidate.dirty_coverage,
          candidateCoverage: candidate.candidate_coverage,
          dirtyHunks: candidate.dirty_hunks,
          exactTransition: candidate.exact_transition,
          finalSnapshot: candidate.final_snapshot,
          prompt: candidate.prompt,
          truncated: candidate.truncated,
          taskAssociation: publicAssociation(associationFor(candidate, associations, userId)),
        })),
      })),
      turns: upstream.turns.map((turn) => ({
        turnId: turn.turn_id,
        triggerMessageId: turn.trigger_message_id,
        botId: turn.bot_id,
        sessionId: turn.session_id ?? null,
        createdAt: turn.created_at,
        prompt: turn.prompt,
      })),
      tasks,
      warnings: [...status.warnings, ...upstream.warnings],
      truncated: status.truncated || upstream.truncated,
    });
  } catch (error) {
    console.error("POST repo workspace provenance error:", error);
    return c.json({ error: "Provenance backend unavailable" }, 502);
  }
}
