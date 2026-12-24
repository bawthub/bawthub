import type { OpsJob } from "../(app)/(dashboard)/tools/approvals/_lib/types";
import { cardOf, isAnnouncedRestartJob } from "./announcedRestart";
import { heldMessagesDetail } from "./heldMessages";
import { activeOpsJobs, operationLabel, operationPhase, operationSucceeded, operationTerminal } from "./liveOpsJobs";
import { isRestartOperation, restartPhrase, restartTarget } from "./restartNames";

/** Height of the docked strip, published on <html> so chat, the reasoning
 * drawer and dashboard pages start below it instead of under it. */
export const OPS_STRIP_OFFSET_VAR = "--ops-strip-offset";

/** How long a finished job stays in the strip with its pass/fail mark. */
export const OPS_OUTCOME_LINGER_MS = 5000;

export type OpsStripTone = "running" | "waiting" | "passed" | "failed";

export type OpsStripRow = {
  job: OpsJob;
  label: string;
  phase: string;
  /** What went wrong, on a finished job that failed. */
  error: string | null;
  tone: OpsStripTone;
  /** Why a "waiting" row isn't running: a release awaiting its deploy
   * approval, or a job queued for a free slot (never dispatched yet). */
  waitingFor: "approval" | "slot" | null;
  requester: string;
  card: string | null;
  /** Repo plus the job's own args (suite, short commit, target, version). */
  detail: string[];
  href: string;
  action: "Details" | "Review";
};

function requesterOf(job: OpsJob): string {
  return job.caller?.bot_id || job.caller?.user_id || job.caller?.actor || "system";
}

const SHA = /^(?:sha256:)?[0-9a-f]{12,64}$/i;
const SKIPPED_ARGS = new Set(["task_id", "task", "card", "release_task", "allow_dirty", "idempotency_key"]);

/** What the job actually is, from its slug and args: "llm-bawt", "focused tests",
 * "a19eacf0", "claude-code-bridge"... Commits and digests shorten to 8 chars. */
export function opsJobDetail(job: OpsJob): string[] {
  const parts: string[] = [];
  const repo = job.operation.includes(".") ? job.operation.split(".")[0] : "";
  if (repo) parts.push(repo);
  const args = Object.entries(job.args ?? {}).sort(([a], [b]) => Number(b === "suite") - Number(a === "suite"));
  for (const [key, value] of args) {
    if (SKIPPED_ARGS.has(key) || value === null || value === undefined || value === "") continue;
    if (key === "suite" && typeof value === "string") parts.push(`${value} tests`);
    else if (typeof value === "string") parts.push(SHA.test(value) ? value.replace(/^sha256:/, "").slice(0, 8) : value);
    else if (typeof value === "number") parts.push(`${key} ${value}`);
    else if (Array.isArray(value)) {
      if (key === "steps") parts.push(`${value.length} steps`);
      else if (value.length === 1 && typeof value[0] === "string") parts.push(String(value[0]).split("/").pop() ?? String(value[0]));
      else if (value.length) parts.push(`${value.length} ${key}`);
    }
  }
  return parts;
}

export function opsJobHref(job: OpsJob, waiting: boolean): string {
  return waiting ? "/ops/approvals?tab=pending" : `/ops/approvals?tab=operations&job=${encodeURIComponent(job.id)}`;
}

export function opsStripRow(job: OpsJob): OpsStripRow {
  const terminal = operationTerminal(job);
  const waiting = !terminal && job.release?.state === "awaiting_deploy_approval";
  const waitingFor = waiting ? "approval" : !terminal && !job.release && job.state === "queued" ? "slot" : null;
  const error = job.release ? job.release.error_text || job.release.error_code : job.error_text;
  const phase = operationPhase(job);
  // TASK-3250: the restart announces itself in plain words.
  const restarting = isAnnouncedRestartJob(job);
  return {
    job,
    label: restarting ? `Restarting ${restartPhrase(restartTarget(job))}` : operationLabel(job),
    phase,
    error: terminal && error ? error : null,
    tone: waitingFor ? "waiting" : !terminal ? "running" : operationSucceeded(job) ? "passed" : "failed",
    waitingFor,
    requester: requesterOf(job),
    card: cardOf(job),
    detail: opsJobDetail(job),
    href: opsJobHref(job, waiting),
    action: waiting ? "Review" : "Details",
  };
}

/** A service restart in progress, shown as its own banner row rather than
 * one item among the ops jobs (TASK-3250). */
export type RestartBannerRow = {
  job: OpsJob;
  /** "the chat server (llm-bawt)", "bot house h2" (restartNames.ts). */
  target: string;
  /** The user's waiting messages (TASK-3257); null when none are held. */
  held: string | null;
  /** Who asked for it: bot, user or "system". */
  requester: string;
  /** The card it runs for ("TASK-12"), when the job names one. */
  card: string | null;
  /** When the restart itself began (the job's start, not its submission or
   * approval wait); null while it still waits, so no clock shows yet. */
  startedAt: string | null;
};

/** Every restart the server announced, oldest first; the held-message line
 * rides on the first one. */
export function restartBannerRows(jobs: readonly OpsJob[], heldMessages = 0): RestartBannerRow[] {
  const held = heldMessagesDetail(heldMessages);
  return jobs.filter(isAnnouncedRestartJob)
    .sort((a, b) => (Date.parse(a.submitted_at ?? "") || 0) - (Date.parse(b.submitted_at ?? "") || 0))
    .map((job, index) => ({
      job,
      target: restartPhrase(restartTarget(job)),
      held: index === 0 ? held : null,
      requester: requesterOf(job),
      card: cardOf(job),
      startedAt: job.started_at || job.dispatched_at || null,
    }));
}

/** Every running job except an announced restart (it has its own row), oldest
 * first, then the one just-finished outcome while it lingers. A finished
 * restart isn't an outcome here: the "back up" toast says it. Empty means the
 * strip shows no jobs. */
export function opsStripRows(jobs: readonly OpsJob[], outcome: OpsJob | null): OpsStripRow[] {
  const active = activeOpsJobs(jobs).filter((job) => !isAnnouncedRestartJob(job))
    .sort((a, b) => (Date.parse(a.submitted_at ?? "") || 0) - (Date.parse(b.submitted_at ?? "") || 0));
  const rows = active.map(opsStripRow);
  const restartOutcome = outcome && !outcome.release && isRestartOperation(outcome.operation)
    && operationSucceeded(outcome);
  if (outcome && operationTerminal(outcome) && !restartOutcome && !active.some((job) => job.id === outcome.id)) rows.push(opsStripRow(outcome));
  return rows;
}

/** Elapsed clock: 45s, 2:14, 1:02:09. */
export function opsElapsed(startIso: string | null, endMs: number): string {
  if (!startIso) return "0s";
  const seconds = Math.max(0, Math.floor((endMs - Date.parse(startIso)) / 1000));
  if (!Number.isFinite(seconds)) return "0s";
  if (seconds < 60) return `${seconds}s`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** A finished job's clock stops at its finish time. */
export function opsRowElapsed(row: OpsStripRow, now: number): string {
  const end = row.job.finished_at && (row.tone === "passed" || row.tone === "failed") ? Date.parse(row.job.finished_at) : now;
  return opsElapsed(row.job.submitted_at, Number.isFinite(end) ? end : now);
}

export type OpsStripCounts = { running: number; waiting: number; failed: number; passed: number };

/** A job queued for a slot or an approval is waiting, not running. */
export function opsStripCounts(rows: readonly OpsStripRow[]): OpsStripCounts {
  const of = (tone: OpsStripTone) => rows.filter((row) => row.tone === tone).length;
  return { running: of("running"), waiting: of("waiting"), failed: of("failed"), passed: of("passed") };
}

export const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export type OpsJobFacts = {
  /** The project the job works on; null for an operation that names none. */
  repo: string | null;
  /** "12 tests", "test_ops.py", "Release prod". */
  what: string;
  /** "Focused tests" on a test run that also names its tests. */
  suite: string | null;
  /** The remaining facts: commit, target, version. */
  meta: string[];
};

/** A job's facts by role, so test runs lead with what they test and every
 * other operation leads with its name. */
export function opsJobFacts(row: OpsStripRow): OpsJobFacts {
  const { job, detail } = row;
  const repo = job.operation.includes(".") ? detail[0] : null;
  const rest = repo ? detail.slice(1) : detail;
  if (!isTestRun(row)) return { repo, what: sentence(row.label), suite: null, meta: rest };
  const suite = typeof job.args?.suite === "string" && job.args.suite ? `${job.args.suite} tests` : null;
  const listed = Array.isArray(job.args?.tests) ? opsJobDetail({ ...job, operation: "", args: { tests: job.args.tests } })[0] : undefined;
  return {
    repo,
    what: listed ?? sentence(suite ?? row.label),
    suite: listed && suite ? sentence(suite) : null,
    meta: rest.filter((fact) => fact !== suite && fact !== listed),
  };
}

export function isTestRun(row: OpsStripRow): boolean {
  return row.job.operation.split(".").pop() === "test-run";
}

/** Rows by project, in the order each project first appears. */
export function groupByRepo(rows: readonly OpsStripRow[]): { repo: string | null; rows: OpsStripRow[] }[] {
  const groups = new Map<string | null, OpsStripRow[]>();
  for (const row of rows) {
    const { repo } = opsJobFacts(row);
    groups.set(repo, [...(groups.get(repo) ?? []), row]);
  }
  return [...groups].map(([repo, members]) => ({ repo, rows: members }));
}
