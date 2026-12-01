import clsx from "clsx";
import { ChevronDown, ChevronRight, ExternalLink, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { PageToolbarAction } from "@/lib/ui/PageToolbar";
import { OPS_RELEASE_WINDOW_EVENT, useLiveRefresh } from "@/app/notifications/liveRefresh";

import { formatFullTimestamp, formatRelativeTime } from "../../_lib/dates";
import { approvedSource, getRelease, getReleaseJob, listReleases, RELEASE_PAGE_SIZE, releaseState, shortIdentity, type ReleaseRun } from "../_lib/releases";
import type { OpsJob } from "../_lib/types";

/** Read-only lifecycle view. The coordinator (not this page) schedules transitions. */
export default function ReleasesPanel({ now, stale = false, onToolbar }: {
  now: number;
  /** The event stream is down, so live updates may have been missed. */
  stale?: boolean;
  onToolbar?: (actions: PageToolbarAction[]) => void;
}) {
  const [offset, setOffset] = useState(0);
  const [releases, setReleases] = useState<ReleaseRun[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<ReleaseRun | null>(null);
  const [parentJob, setParentJob] = useState<OpsJob | null>(null);
  const [deployJob, setDeployJob] = useState<OpsJob | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null);
  const listSequence = useRef(0);
  const detailSequence = useRef(0);

  const refresh = useCallback(async () => {
    const sequence = ++listSequence.current;
    setLoading(true);
    try {
      const response = await listReleases(offset);
      if (sequence !== listSequence.current) return;
      setReleases(response.releases);
      setTotal(response.total);
      setRefreshedAt(Date.now());
      setError(null);
    } catch (e) {
      if (sequence === listSequence.current) setError(e instanceof Error ? e.message : "Failed to load releases");
    } finally {
      if (sequence === listSequence.current) setLoading(false);
    }
  }, [offset]);

  const refreshDetail = useCallback(async () => {
    if (!selected) return;
    const sequence = ++detailSequence.current;
    setDetailLoading(true);
    try {
      const release = await getRelease(selected);
      if (sequence !== detailSequence.current) return;
      setDetail(release);
      setDetailError(null);
      // Job failures must not conceal a valid release timeline.
      const [parent, child] = await Promise.allSettled([
        getReleaseJob(release.parent_job_id),
        release.deploy_job_id ? getReleaseJob(release.deploy_job_id) : Promise.resolve(null),
      ]);
      if (sequence !== detailSequence.current) return;
      setParentJob(parent.status === "fulfilled" ? parent.value : null);
      setDeployJob(child.status === "fulfilled" ? child.value : null);
      if (parent.status === "rejected" || child.status === "rejected") {
        setDetailError("Some job details are unavailable. Release state and events remain authoritative; refresh to retry.");
      }
    } catch (e) {
      if (sequence === detailSequence.current) setDetailError(e instanceof Error ? e.message : "Failed to load release detail");
    } finally {
      if (sequence === detailSequence.current) setDetailLoading(false);
    }
  }, [selected]);

  useEffect(() => {
    let active = true;
    const sequence = listSequence;
    queueMicrotask(() => { if (active) void refresh(); });
    return () => { active = false; ++sequence.current; };
  }, [refresh]);
  useEffect(() => {
    let active = true;
    const sequence = detailSequence;
    queueMicrotask(() => { if (active) void refreshDetail(); });
    return () => { active = false; ++sequence.current; };
  }, [refreshDetail]);
  // No timers (TASK-1184): release moves arrive as ops_release_transition, or
  // as state_changed ops_releases when there is no caller user; app:resync
  // repairs anything missed. A release move changes the list row; it or one
  // of its jobs changes the detail.
  useLiveRefresh(() => { void refresh(); }, {
    windowEvents: [OPS_RELEASE_WINDOW_EVENT],
    stateTopics: ["ops_releases"],
  });
  useLiveRefresh(() => { void refreshDetail(); }, {
    enabled: selected !== null,
    systemKinds: ["ops_job"],
    windowEvents: [OPS_RELEASE_WINDOW_EVENT],
    stateTopics: ["ops_releases", "ops_jobs"],
  });

  const choose = (id: string | null) => {
    setSelected(id);
    setDetail(null);
    setParentJob(null);
    setDeployJob(null);
    setDetailError(null);
  };

  // The page's toolbar owns the button; this view owns the fetches it runs.
  const busy = loading || detailLoading;
  useEffect(() => {
    onToolbar?.([{
      label: "Refresh releases", Icon: RefreshCw, onClick: () => { void refresh(); void refreshDetail(); }, disabled: busy, busy,
    }]);
  }, [onToolbar, busy, refresh, refreshDetail]);
  useEffect(() => () => onToolbar?.([]), [onToolbar]);

  return (
    <section aria-label="Production releases" className="space-y-3 rounded-2xl border border-white/10 bg-black/20 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-reading font-semibold text-white/90">Production releases</h2>
        <span className="text-caption text-white/60">Agent approvals and verified-person Run authorize build and conditional deploy together for the frozen scope. Older build-only runs may still need deploy approval. This view starts neither.</span>
      </div>
      <p className="text-caption text-white/60">Coordinator updates appear live as releases change. A verified build is not a deployment; unknown outcomes require investigation, not a retry.</p>
      {refreshedAt && <p className="text-caption text-white/60">Last refreshed {new Date(refreshedAt).toLocaleTimeString()}{stale && <span className="ml-2 text-amber-300">Stale data — refresh before deciding.</span>}</p>}
      {error && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 p-3 text-body text-red-300">{error}</p>}
      {loading && !refreshedAt ? <p role="status" className="py-6 text-body text-white/70">Loading release history…</p> : null}
      {!loading && !error && releases.length === 0 && <p className="py-6 text-body text-white/70">No releases recorded yet.</p>}
      <div className="space-y-2">
        {releases.map((release) => {
          const open = selected === release.id;
          const current = open && detail?.id === release.id ? detail : release;
          const phase = releaseState(current.state);
          return (
            <article key={release.id} className="min-w-0 rounded-xl border border-sky-200/[0.14] bg-white/[0.02]">
              <button type="button" aria-expanded={open} onClick={() => choose(open ? null : release.id)}
                className="flex min-h-14 w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2 text-left hover:bg-sky-400/[0.055] focus-visible:outline-2 focus-visible:outline-sky-300">
                {open ? <ChevronDown className="h-4 w-4 shrink-0 text-white/60" /> : <ChevronRight className="h-4 w-4 shrink-0 text-white/60" />}
                <span className="font-semibold text-white/90">{current.tag || current.release_task}</span>
                <span className={clsx("rounded-md px-2 py-1 text-caption font-medium", phase.tone)}>{phase.label}</span>
                <span className="min-w-0 break-all font-mono text-caption text-white/60">{current.release_task} · {shortIdentity(current.id, 8)}</span>
                <span className="ml-auto text-caption tabular-nums text-white/60" title={formatFullTimestamp(current.updated_at)}>{formatRelativeTime(current.updated_at, now)}</span>
              </button>
              {open && <div className="space-y-4 border-t border-white/10 px-3 pb-4 pt-3 text-body">
                {detailLoading && !detail && <p role="status" className="text-white/70">Loading events and jobs…</p>}
                {detailError && <p role="alert" className="text-amber-300">{detailError}</p>}
                <p className="text-white/70">{phase.note}</p>
                {current.error_text && <p className="break-words rounded-lg bg-red-500/10 p-2 text-red-300">{current.error_code && `${current.error_code}: `}{current.error_text}</p>}
                <div className="grid gap-3 md:grid-cols-2">
                  <Info title="Authorized remote source">
                    <p>{current.github_repository}@{current.canonical_branch} approved head <Identity value={approvedSource(current)} /></p>
                    {current.source_sha && <p>Published release commit <Identity value={current.source_sha} /></p>}
                    <p>Task {current.release_task} · bump {current.bump}</p>
                    <p>Deploy authority: {current.release_plan?.deploy_authorization === "after_verified_build" ? "included in initial approval" : "separate approval (older release)"}</p>
                    {typeof current.release_plan?.expected_current_image_id === "string" && <p>Approved production baseline <Identity value={current.release_plan.expected_current_image_id} /></p>}
                    <p className="break-all">Request ID: <span className="font-mono">{current.release_request_id}</span></p>
                  </Info>
                  <Info title="Remote build and receipt">
                    {current.github_run_url && /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\/\d+$/.test(current.github_run_url) ?
                      <a href={current.github_run_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sky-300 underline-offset-2 hover:underline">GitHub run {current.github_run_id} <ExternalLink className="h-3.5 w-3.5" /></a> :
                      <p>GitHub run {current.github_run_id || "not correlated yet"}</p>}
                    <p>Attempt {current.github_run_attempt ?? "—"} · same-run reruns {current.rerun_count}</p>
                    <p>Receipt: {current.receipt ? String(current.receipt.status || "recorded") : "awaiting verification"}{current.receipt_verified_at && ` · verified ${formatFullTimestamp(current.receipt_verified_at)}`}</p>
                    <p>Deployable: {current.deployable ? current.release_plan?.deploy_authorization === "after_verified_build" ? "yes — conditional deploy authorized" : "yes — needs separate approval" : "no"}</p>
                  </Info>
                  <Info title="Image identity">
                    <p>Version {current.version ? `v${current.version}` : "—"} · tag {current.tag || "—"}</p>
                    <p className="break-all font-mono" title={current.digest || undefined}>Digest {current.digest || "—"}</p>
                    <p className="break-all">Repository {current.image_repository || "—"}</p>
                  </Info>
                  <Info title="Deploy decision and jobs">
                    <p>Build job: <span className="break-all font-mono">{current.parent_job_id}</span>{parentJob && ` · ${parentJob.state}`}</p>
                    <p>{current.release_plan?.deploy_authorization === "after_verified_build" ? "Initial approval covers conditional deploy" : "Deploy approval"}: <span className="break-all font-mono">{current.release_plan?.deploy_authorization === "after_verified_build" ? parentJob?.approval_request_id || "operator run" : current.deploy_approval_request_id || "not requested"}</span></p>
                    <p>Deploy job: <span className="break-all font-mono">{current.deploy_job_id || "not started"}</span>{deployJob && ` · ${deployJob.state}`}</p>
                    {deployJob?.deployment && <div className="space-y-1 rounded-lg border border-white/10 p-2">
                      <p>Worker: {deployJob.deployment.action} · {deployJob.deployment.phase}{deployJob.deployment.failed_phase && ` · failed at ${deployJob.deployment.failed_phase}`}</p>
                      <p>Previous image: <span className="break-all font-mono">{deployJob.deployment.previous?.image_ref || deployJob.deployment.previous?.image_id || "—"}</span></p>
                      <p>Attempted image: <span className="break-all font-mono">{deployJob.deployment.deployed?.image_ref || deployJob.deployment.deployed?.image_id || "—"}</span></p>
                      {deployJob.deployment.restored && <p className="text-amber-300">Previous image restored by the worker.</p>}
                      {deployJob.deployment.warnings.map((warning) => <p key={warning} className="text-amber-300">{warning}</p>)}
                    </div>}
                  </Info>
                </div>
                {current.production_identity && <Info title="Production identity verified at completion (not live health)">
                  <p>Version {current.production_identity.version || "—"} · workflow run {current.production_identity.workflow_run_id || "—"}</p>
                  <p className="break-all font-mono">Source {current.production_identity.source_sha || "—"}</p>
                  <p className="break-all font-mono">Digest {current.production_identity.digest || "—"}</p>
                  <p>{current.production_identity.verified_at ? formatFullTimestamp(current.production_identity.verified_at) : "Verification time unavailable"}</p>
                </Info>}
                <Info title="Lifecycle events">
                  {!current.events ? <p>Loading durable events…</p> : current.events.length === 0 ? <p>No events recorded.</p> :
                    <ol className="space-y-2">{[...current.events].sort((a, b) => a.sequence - b.sequence).map((event) =>
                      <li key={event.id} className="rounded-lg border border-sky-200/[0.12] p-2">
                        <div className="flex flex-wrap gap-x-2 text-white/85"><span className="font-mono">#{event.sequence}</span><span className="font-medium">{event.event_type.replaceAll("_", " ")}</span><span className="text-white/60">{releaseState(event.state).label}</span>
                          <time className="ml-auto text-caption text-white/60">{event.created_at ? formatFullTimestamp(event.created_at) : "—"}</time></div>
                        {Object.keys(event.detail || {}).length > 0 && <pre className="mt-1 whitespace-pre-wrap break-all font-mono text-caption text-white/70">{JSON.stringify(event.detail, null, 2)}</pre>}
                      </li>)}</ol>}
                </Info>
              </div>}
            </article>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-3 text-body text-white/70">
        <span>{total === null ? "Release total unavailable" : `${Math.min(offset + 1, total)}–${Math.min(offset + releases.length, total)} of ${total} releases`}</span>
        <button type="button" onClick={() => { choose(null); setOffset(Math.max(0, offset - RELEASE_PAGE_SIZE)); }} disabled={loading || offset === 0}
          className="min-h-11 rounded-lg border border-white/15 px-3 hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-sky-300 disabled:cursor-not-allowed disabled:opacity-40">Previous</button>
        <button type="button" onClick={() => { choose(null); setOffset(offset + RELEASE_PAGE_SIZE); }} disabled={loading || total === null || offset + releases.length >= total}
          className="min-h-11 rounded-lg border border-white/15 px-3 hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-sky-300 disabled:cursor-not-allowed disabled:opacity-40">Next</button>
      </div>
    </section>
  );
}

function Info({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="min-w-0 space-y-1 rounded-lg border border-sky-200/[0.12] bg-white/[0.02] p-3 text-caption leading-relaxed text-white/70">
    <h3 className="mb-2 text-body font-semibold text-white/90">{title}</h3>{children}
  </section>;
}

function Identity({ value }: { value: string | null }) {
  return <span className="break-all font-mono" title={value || undefined}>{value || "not resolved yet"}</span>;
}
