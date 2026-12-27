import { api, type OpsJob } from "@/lib/opsApi";

/** TASK-1030: read-only release lifecycle projection from llm-bawt. */
export type ReleaseEvent = {
  id: string;
  sequence: number;
  event_type: string;
  state: string;
  detail: Record<string, unknown>;
  created_at: string | null;
};

export type ReleaseRun = {
  id: string;
  parent_job_id: string;
  release_request_id: string;
  state: string;
  terminal: boolean;
  release_task: string;
  bump: string;
  github_repository: string;
  canonical_branch: string;
  source_sha: string | null;
  release_plan: Record<string, unknown>;
  github_run_id: string | null;
  github_run_attempt: number | null;
  github_run_url: string | null;
  rerun_count: number;
  deployable: boolean;
  version: string | null;
  tag: string | null;
  digest: string | null;
  image_repository: string | null;
  deploy_job_id: string | null;
  error_code: string | null;
  error_text: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  events?: ReleaseEvent[];
  /** Populated only after independent production identity verification. */
  production_identity?: {
    version?: string | null;
    source_sha?: string | null;
    digest?: string | null;
    workflow_run_id?: string | null;
    verified_at?: string | null;
  } | null;
};

export const RELEASE_PAGE_SIZE = 25;

export async function listReleases(offset: number): Promise<{ releases: ReleaseRun[]; total: number; limit: number; offset: number }> {
  const result = await api<{ releases: ReleaseRun[]; total: number; limit: number; offset: number }>(
    `/ops/releases?limit=${RELEASE_PAGE_SIZE}&offset=${offset}`,
  );
  if (!Array.isArray(result.releases) || typeof result.total !== "number" || result.limit !== RELEASE_PAGE_SIZE || result.offset !== offset) {
    throw new Error("Release list returned an unexpected pagination response");
  }
  return result;
}

export async function getRelease(id: string): Promise<ReleaseRun> {
  const result = await api<ReleaseRun>(`/ops/releases/${encodeURIComponent(id)}`);
  if (result.id !== id || !Array.isArray(result.events)) throw new Error("Release detail returned without its event timeline");
  return result;
}

export async function getReleaseJob(id: string): Promise<OpsJob> {
  const result = await api<OpsJob>(`/ops/jobs/${encodeURIComponent(id)}?output_tail_bytes=4096`);
  if (result.id !== id) throw new Error("Release job response did not match the requested job");
  return result;
}

/** The release is ready to deploy and holds until a live call ends. */
export function releaseWaitsForCall(release: { terminal: boolean; error_code?: string | null }): boolean {
  return !release.terminal && release.error_code === "live_call";
}

/** What to say about a release now: its state, or the call it waits for. */
export function releaseStatus(release: Pick<ReleaseRun, "state" | "terminal" | "error_code">): ReturnType<typeof releaseState> {
  if (!releaseWaitsForCall(release)) return releaseState(release.state);
  return {
    label: "Waiting for a call to end", tone: "text-amber-300 bg-amber-500/15",
    note: "The deploy starts by itself when the call ends. If the call runs too long, the release stops and production stays as it is.",
  };
}

export function releaseState(state: string): { label: string; tone: string; note: string } {
  switch (state) {
    case "queued": return { label: "Queued", tone: "text-sky-300 bg-sky-500/15", note: "Waiting to check the frozen release inputs." };
    case "dispatching": return { label: "Dispatching build", tone: "text-sky-300 bg-sky-500/15", note: "Correlating the remote build; no duplicate dispatch if the response is uncertain." };
    case "recovering": return { label: "Recovering build", tone: "text-amber-300 bg-amber-500/15", note: "Checking the existing remote run and its receipt; not a new deployment." };
    case "preflight": return { label: "Preflight", tone: "text-sky-300 bg-sky-500/15", note: "Checking remote source and frozen release inputs." };
    case "dispatching_build": return { label: "Dispatching build", tone: "text-sky-300 bg-sky-500/15", note: "Correlating the GitHub run; no second dispatch if the response is uncertain." };
    case "building": return { label: "Building", tone: "text-sky-300 bg-sky-500/15", note: "Remote build in progress; not deployed." };
    case "build_failed_safe": return { label: "Build failed safely", tone: "text-red-300 bg-red-500/15", note: "No deployable image was verified." };
    case "build_partial": return { label: "Partial build", tone: "text-amber-300 bg-amber-500/15", note: "Do not redispatch: inspect this run and its receipt." };
    case "build_complete": return { label: "Build verified", tone: "text-emerald-300 bg-emerald-500/15", note: "Verified image is not yet deployed." };
    case "deploying": return { label: "Deploying", tone: "text-sky-300 bg-sky-500/15", note: "Deployment is in progress; wait for production verification." };
    case "deployed": return { label: "Deployed", tone: "text-emerald-300 bg-emerald-500/15", note: "Production identity was verified when this release finished; this is not a live health check." };
    case "deploy_failed_restored": return { label: "Previous image restored", tone: "text-red-300 bg-red-500/15", note: "Deployment failed and the previous image was restored." };
    case "deploy_declined": return { label: "Deploy declined", tone: "text-amber-300 bg-amber-500/15", note: "Verified build was not deployed." };
    case "lost_requires_inspection": return { label: "Outcome unknown", tone: "text-red-300 bg-red-500/15", note: "Inspect the GitHub run, jobs and production target. Never retry blindly." };
    default: return { label: state.replaceAll("_", " "), tone: "text-white/70 bg-white/10", note: "Check the event timeline for the latest recorded outcome." };
  }
}

export function approvedSource(release: Pick<ReleaseRun, "release_plan">): string | null {
  return typeof release.release_plan?.expected_sha === "string" ? release.release_plan.expected_sha : null;
}

export function shortIdentity(value: string | null | undefined, length = 12): string {
  return value ? value.replace(/^sha256:/, "").slice(0, length) : "—";
}
