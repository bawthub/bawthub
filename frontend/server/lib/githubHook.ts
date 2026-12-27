/**
 * TASK-2927: failed GitHub Actions jobs on a repository's default branch wake
 * a fleet coordinator instead of only emailing the owner.
 *
 * GitHub sends `workflow_job` webhooks signed with a shared secret
 * (X-Hub-Signature-256). The secret file comes from
 * BAWTHUB_GITHUB_HOOK_SECRET_FILE, else `github-hook-secret` beside the
 * service token file; without it the hook is disabled. A job event carries
 * its steps, so the notice names the failing step without a GitHub token.
 *
 * One notice per failed run attempt, not per job: the trigger id is derived
 * from repository, run id and attempt, and the notice holds only run-level
 * facts, so every failed job of that run (and any redelivery) sends the same
 * bytes and llm-bawt admits it once. Job and step names differ per job, so
 * they stay out of the notice; `--log-failed` lists them.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
export { githubHookSecret } from "./auth/githubHookSecret";

/** Constant-time check of GitHub's `sha256=<hex>` signature over the raw body. */
export function githubSignatureValid(body: Buffer, header: string | undefined, secret: string): boolean {
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header?.trim() ?? "");
  if (!m) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  return timingSafeEqual(Buffer.from(m[1].toLowerCase(), "hex"), expected);
}

export type JobFailure = {
  repo: string;
  workflow: string;
  job: string;
  branch: string;
  sha: string;
  runId: number;
  jobId: number;
  attempt: number;
  url: string;
  conclusion: string;
  failedSteps: string[];
};

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** A failed job on the repository's default branch, or null for anything else. */
export function parseJobFailure(event: string | undefined, payload: unknown): JobFailure | null {
  if (event !== "workflow_job" || !payload || typeof payload !== "object") return null;
  const p = payload as { action?: unknown; workflow_job?: Record<string, unknown>; repository?: Record<string, unknown> };
  const job = p.workflow_job, repo = p.repository;
  if (p.action !== "completed" || !job || !repo) return null;
  if (!FAILED.has(str(job.conclusion))) return null;
  const branch = str(job.head_branch);
  if (!branch || branch !== str(repo.default_branch)) return null;
  const runId = Number(job.run_id), jobId = Number(job.id), attempt = Number(job.run_attempt) || 1;
  if (!Number.isSafeInteger(runId) || !Number.isSafeInteger(jobId) || !str(repo.full_name)) return null;
  const steps: unknown[] = Array.isArray(job.steps) ? job.steps : [];
  return {
    repo: str(repo.full_name),
    workflow: str(job.workflow_name) || "workflow",
    job: str(job.name) || "job",
    branch,
    sha: str(job.head_sha),
    runId,
    jobId,
    attempt,
    url: str(job.html_url),
    conclusion: str(job.conclusion),
    failedSteps: steps
      .filter((s): s is Record<string, unknown> => !!s && typeof s === "object" && "conclusion" in s && FAILED.has(str(s.conclusion)))
      .map((s) => str(s.name))
      .filter(Boolean),
  };
}

export const failureKey = (f: JobFailure) => `github-actions:${f.repo}:run:${f.runId}:${f.attempt}`;

export function failureMessage(f: JobFailure): string {
  const attempt = f.attempt > 1 ? ` (attempt ${f.attempt})` : "";
  return [
    `[GitHub Actions failed] ${f.repo} · ${f.workflow} on ${f.branch} at ${f.sha.slice(0, 9)}`,
    `Run: https://github.com/${f.repo}/actions/runs/${f.runId}${attempt}`,
    `Failing jobs, steps and output: gh run view ${f.runId} -R ${f.repo} --log-failed`,
    "Find the cause and route the fix to its owner. This is the only notice for this run, however many jobs failed.",
    "This is an automated system notice; there is no sender to reply to.",
  ].join("\n");
}
