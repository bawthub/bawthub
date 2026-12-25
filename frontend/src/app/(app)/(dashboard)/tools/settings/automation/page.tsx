"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronUp, Loader2, RefreshCw, X } from "lucide-react";
import clsx from "clsx";

import SectionHeader from "../_components/SectionHeader";
import ImpactNotice from "../_components/ImpactNotice";
import JobModelsSection from "./JobModelsSection";
import AutoRoutingSection from "@/app/tools/routing/AutoRoutingSection";
import JobConfiguration from "./JobConfiguration";
import { ParameterValues } from "./SchemaParametersEditor";
import type { JobConfigurationValue } from "./jobConfiguration";
import { Badge, Button, Select } from "@/lib/ui";
import type { SelectOption } from "@/lib/ui";
import { formatRelativeTime, toEpochMs } from "../../_lib/dates";
import { fetchJson } from "../../_lib/fetchJson";
import { useLiveRefresh } from "@/app/notifications/liveRefresh";
import { useBotIcon } from "@/app/chat/useBotIcon";
import RetryButton from "../../../tasks/_components/RetryButton";
import ErrorState from "../../_components/ErrorState";

/* ── Types ──────────────────────────────────────────────────────── */

interface ScheduledJob extends JobConfigurationValue {
  job_type: string;
  bot_id: string | null;
  last_run_at: string | null;
  next_run_at: string | null;
  created_at?: string | null;
  last_status: string | null;
  last_duration_ms: number | null;
  last_error: string | null;
}

interface JobsResponse {
  jobs: ScheduledJob[];
  total_count: number;
}

interface JobRun {
  id: string;
  job_id: string;
  job_type: string | null;
  bot_id: string | null;
  status: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  error_message: string | null;
  result?: { parameters?: Record<string, unknown> | null } | null;
}

interface JobRunsResponse {
  runs: JobRun[];
  total_count: number;
}

interface BotInfo {
  slug: string;
  name: string;
  color?: string | null;
}

interface BotsResponse {
  data: BotInfo[];
}

/* ── Helpers ────────────────────────────────────────────────────── */

const JOB_TYPE_OPTIONS: SelectOption[] = [
  { value: "all", label: "All job types" },
  { value: "profile_maintenance", label: "Profile Maintenance" },
  { value: "history_summarization", label: "History Summarization" },
  { value: "idle_context_reset", label: "Idle Context Reset" },
  { value: "media_gc", label: "Media GC" },
  { value: "tool_result_gc", label: "Tool Result GC" },
  { value: "harness_version_check", label: "Harness Version Check" },
  { value: "playground_expiry", label: "Playground Expiry" },
  // send_prompt is omitted: prompt schedules live on the Schedules page.
];

function titleCase(slug: string): string {
  return slug
    .split("_")
    .map((part) => (part.length ? part[0].toUpperCase() + part.slice(1) : part))
    .join(" ");
}

function formatRelativeFuture(value: unknown, now = Date.now()): string {
  const epoch = toEpochMs(value);
  if (epoch === null) return "—";

  const deltaMs = epoch - now;
  if (deltaMs <= 0) {
    // Past or due
    return formatRelativeTime(value, now);
  }

  const seconds = Math.floor(deltaMs / 1000);
  if (seconds < 60) return `in ${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `in ${hours}h`;
  const days = Math.floor(hours / 24);
  return `in ${days}d`;
}

function formatDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 2 : 1)}s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s - m * 60);
  return `${m}m ${rem}s`;
}

type RunTone = "success" | "failed" | "running" | "skipped" | "unknown";

function runTone(status: string | null | undefined): RunTone {
  if (!status) return "unknown";
  const s = status.toLowerCase();
  if (s === "success" || s === "succeeded" || s === "ok") return "success";
  if (s === "failed" || s === "error" || s === "errored") return "failed";
  if (s === "running" || s === "pending" || s === "started") return "running";
  if (s === "skipped" || s === "noop" || s === "no_op") return "skipped";
  return "unknown";
}

const DOT_CLASSES: Record<RunTone, string> = {
  success: "bg-emerald-400",
  failed: "bg-red-400",
  running: "bg-cyan-400 animate-pulse",
  skipped: "bg-slate-400",
  unknown: "bg-white/30",
};

function StatusDot({ tone, label }: { tone: RunTone; label?: string }) {
  return (
    <span
      role="img"
      aria-label={label ?? tone}
      className={clsx(
        "inline-block h-2 w-2 shrink-0 rounded-full",
        DOT_CLASSES[tone]
      )}
    />
  );
}

/* ── Notice (matches prompts/page pattern) ──────────────────────── */

type NoticeTone = "success" | "error";

function Notice({
  tone,
  message,
  onDismiss,
}: {
  tone: NoticeTone;
  message: string;
  onDismiss?: () => void;
}) {
  const cls =
    tone === "success"
      ? "border-emerald-300/20 bg-emerald-400/10 text-emerald-200"
      : "border-red-300/20 bg-red-400/10 text-red-200";
  return (
    <div className={`flex items-center gap-2 rounded-xl border px-3 py-1.5 text-caption ${cls}`}>
      {tone === "success" ? (
        <Check className="h-3 w-3 shrink-0" />
      ) : (
        <X className="h-3 w-3 shrink-0" />
      )}
      <span className="flex-1">{message}</span>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="ml-auto shrink-0 opacity-60 hover:opacity-100"
          aria-label="Dismiss"
        >
          <X className="h-3 w-3" />
        </button>
      ) : null}
    </div>
  );
}

/* ── Fetchers ───────────────────────────────────────────────────── */

/* ── Page ───────────────────────────────────────────────────────── */

export default function AutomationSettingsPage() {
  const queryClient = useQueryClient();
  const [botFilter, setBotFilter] = useState<string>("all"); // "all" | "global" | <slug>
  const [jobTypeFilter, setJobTypeFilter] = useState<string>("all");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<{ tone: NoticeTone; message: string } | null>(null);

  const jobsQuery = useQuery<JobsResponse>({
    queryKey: ["settings-automation", "jobs", botFilter, jobTypeFilter],
    queryFn: () => {
      const params = new URLSearchParams();
      if (jobTypeFilter !== "all") params.set("job_type", jobTypeFilter);
      if (botFilter !== "all" && botFilter !== "global") params.set("bot_id", botFilter);
      const qs = params.toString();
      return fetchJson<JobsResponse>(`/api/chat/proxy/v1/jobs${qs ? `?${qs}` : ""}`);
    },
    staleTime: 10_000,
    // No timer: run start/finish arrives as state_changed maintenance_jobs,
    // and app:resync repairs anything missed (TASK-1184).
  });
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: ["settings-automation"] }); }, {
    stateTopics: ["maintenance_jobs"],
  });

  const botsQuery = useQuery<BotsResponse>({
    queryKey: ["settings-automation", "bots"],
    queryFn: () => fetchJson<BotsResponse>("/api/chat/proxy/v1/bots"),
    staleTime: 60_000,
  });

  const triggerMutation = useMutation({
    mutationFn: async ({ jobType, botId }: { jobType: string; botId: string | null }) => {
      const body: Record<string, unknown> = {};
      if (botId) body.bot_id = botId;
      const res = await fetch(`/api/chat/proxy/v1/jobs/${encodeURIComponent(jobType)}/trigger`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(text || `Trigger failed (${res.status})`);
      }
      return (await res.json()) as { success?: boolean; job_type?: string };
    },
    onSuccess: (_data, variables) => {
      setNotice({
        tone: "success",
        message: `Triggered ${titleCase(variables.jobType)} — should run within seconds.`,
      });
      void queryClient.invalidateQueries({ queryKey: ["settings-automation", "jobs"] });
    },
    onError: (err) => {
      setNotice({
        tone: "error",
        message: err instanceof Error ? err.message : "Trigger failed.",
      });
    },
  });

  const bots = useMemo(() => botsQuery.data?.data ?? [], [botsQuery.data?.data]);
  const allJobs = useMemo(() => jobsQuery.data?.jobs ?? [], [jobsQuery.data?.jobs]);

  // Apply client-side bot filter (the "global" pill is local — wildcard rows have null bot_id or "*").
  const filteredJobs = useMemo(() => {
    if (botFilter === "global") {
      return allJobs.filter((j) => !j.bot_id || j.bot_id === "*");
    }
    return allJobs;
  }, [allJobs, botFilter]);

  const toggleExpanded = (jobId: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(jobId)) next.delete(jobId);
      else next.add(jobId);
      return next;
    });
  };

  const botIcon = useBotIcon();
  const botOptions = useMemo<SelectOption[]>(
    () => [
      { value: "all", label: "All bots" },
      { value: "global", label: "Global jobs (*)" },
      ...bots.map((b) => ({ value: b.slug, label: b.name || b.slug, icon: botIcon(b.slug) })),
    ],
    [bots, botIcon]
  );

  return (
    <>
      <SectionHeader
        title="Automation"
        description="Scheduled jobs and recurring background tasks."
        rightSlot={
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void jobsQuery.refetch();
            }}
            disabled={jobsQuery.isFetching}
            aria-label="Refresh jobs"
          >
            {jobsQuery.isFetching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>Refresh</span>
          </Button>
        }
      />

      <div className="space-y-4">
        <ImpactNotice tone="info">
          Scheduled jobs run in the background. Trigger-now forces a run within seconds.
        </ImpactNotice>

        <AutoRoutingSection />
        <JobModelsSection />

        {notice ? (
          <Notice
            tone={notice.tone}
            message={notice.message}
            onDismiss={() => setNotice(null)}
          />
        ) : null}

        {/* Filter bar: two equal dropdowns use the full content width (TASK-1406). */}
        <div className="grid gap-2 sm:grid-cols-2">
          <Select
            value={botFilter}
            onChange={(v) => setBotFilter(v)}
            options={botOptions}
            size="md"
          />
          <Select
            value={jobTypeFilter}
            onChange={(v) => setJobTypeFilter(v)}
            options={JOB_TYPE_OPTIONS}
            size="md"
          />
        </div>

        {/* Jobs list */}
        <div className="space-y-3">
          {jobsQuery.isLoading ? (
            <div className="flex items-center gap-2 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)] p-4 text-caption text-[var(--text-secondary)]">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Loading jobs…
            </div>
          ) : jobsQuery.isError ? (
            <ErrorState title="Jobs couldn't be loaded." action={<RetryButton label="Retry loading jobs"
              onRetry={() => void jobsQuery.refetch()} retrying={jobsQuery.isFetching} />} />
          ) : filteredJobs.length === 0 ? (
            <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)] p-6 text-center text-body text-[var(--text-secondary)]">
              No jobs scheduled.
            </div>
          ) : (
            filteredJobs.map((job) => (
              <JobCard
                key={job.id}
                job={job}
                expanded={expanded.has(job.id)}
                onToggleExpanded={() => toggleExpanded(job.id)}
                onTrigger={() =>
                  triggerMutation.mutate({ jobType: job.job_type, botId: job.bot_id })
                }
                triggering={
                  triggerMutation.isPending &&
                  triggerMutation.variables?.jobType === job.job_type &&
                  triggerMutation.variables?.botId === job.bot_id
                }
              />
            ))
          )}
        </div>
      </div>
    </>
  );
}

/* ── Job card ───────────────────────────────────────────────────── */

function JobCard({
  job,
  expanded,
  onToggleExpanded,
  onTrigger,
  triggering,
}: {
  job: ScheduledJob;
  expanded: boolean;
  onToggleExpanded: () => void;
  onTrigger: () => void;
  triggering: boolean;
}) {
  const botIcon = useBotIcon();
  const tone = runTone(job.last_status);
  const scope = job.bot_id && job.bot_id !== "*" ? job.bot_id : "global";

  return (
    <div className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)] p-4 sm:p-5">
      {/* Top row: type + scope + enabled */}
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-body font-semibold text-[var(--text-primary)]">
          {titleCase(job.job_type)}
        </h3>
        <Badge tone="neutral" size="sm" icon={botIcon(job.bot_id)}>
          {scope}
        </Badge>
        <Badge tone={job.enabled ? "good" : "stale"} size="sm">
          {job.enabled ? "enabled" : "disabled"}
        </Badge>
      </div>

      {/* Second row: schedule + last/next run */}
      <div className="mt-3 grid grid-cols-1 gap-2 text-caption text-[var(--text-secondary)] sm:grid-cols-3">
        <div>
          <span className="block text-caption uppercase tracking-wider text-[var(--text-muted)]">
            Schedule
          </span>
          Every {job.interval_minutes} minute{job.interval_minutes === 1 ? "" : "s"}
        </div>
        <div>
          <span className="block text-caption uppercase tracking-wider text-[var(--text-muted)]">
            Last run
          </span>
          <span className="inline-flex items-center gap-1.5">
            <StatusDot tone={tone} label={job.last_status ?? "no run"} />
            <span>{job.last_run_at ? formatRelativeTime(job.last_run_at) : "Never"}</span>
            {job.last_status ? (
              <span className="text-[var(--text-muted)]">({job.last_status})</span>
            ) : null}
          </span>
        </div>
        <div>
          <span className="block text-caption uppercase tracking-wider text-[var(--text-muted)]">
            Next run
          </span>
          {job.enabled ? formatRelativeFuture(job.next_run_at) : <span className="opacity-60">paused</span>}
        </div>
      </div>

      {/* Last error (preview) */}
      {tone === "failed" && job.last_error ? (
        <div className="mt-3 rounded-lg border border-red-400/20 bg-red-500/5 px-2.5 py-1.5 text-caption text-red-200/90">
          <span className="opacity-70">Last error: </span>
          <span className="line-clamp-2">{job.last_error}</span>
        </div>
      ) : null}

      <JobConfiguration
        job={job}
        actions={
          <>
            <Button
              variant="secondary"
              size="md"
              onClick={onToggleExpanded}
              className="min-h-11 flex-1 sm:flex-none"
              aria-expanded={expanded}
              aria-controls={`runs-${job.id}`}
            >
              {expanded ? (
                <>
                  <ChevronUp className="h-3.5 w-3.5" /> Hide runs
                </>
              ) : (
                <>
                  <ChevronDown className="h-3.5 w-3.5" /> View runs
                </>
              )}
            </Button>
            <Button
              variant="primary"
              size="md"
              onClick={onTrigger}
              disabled={triggering}
              loading={triggering}
              className="min-h-11 flex-1 sm:flex-none"
            >
              Trigger now
            </Button>
          </>
        }
      />

      {expanded ? (
        <div id={`runs-${job.id}`} className="mt-4 border-t border-[var(--border-default)]/60 pt-3">
          <RunsPanel jobId={job.id} />
        </div>
      ) : null}
    </div>
  );
}

/* ── Runs panel ─────────────────────────────────────────────────── */

function RunsPanel({ jobId }: { jobId: string }) {
  const botIcon = useBotIcon();
  const runsQuery = useQuery<JobRunsResponse>({
    queryKey: ["settings-automation", "runs", jobId],
    queryFn: () =>
      fetchJson<JobRunsResponse>(
        `/api/chat/proxy/v1/jobs/runs?${new URLSearchParams({ job_id: jobId, limit: "10", include_result: "true" }).toString()}`
      ),
    staleTime: 5_000,
  });

  if (runsQuery.isLoading) {
    return (
      <div className="flex items-center gap-2 text-caption text-[var(--text-muted)]">
        <Loader2 className="h-3 w-3 animate-spin" />
        Loading runs…
      </div>
    );
  }

  if (runsQuery.isError) {
    return (
      <ErrorState title="Runs couldn't be loaded." action={<RetryButton label="Retry loading runs"
        onRetry={() => void runsQuery.refetch()} retrying={runsQuery.isFetching} />} />
    );
  }

  const runs = runsQuery.data?.runs ?? [];

  if (runs.length === 0) {
    return (
      <div className="text-caption text-[var(--text-muted)]">No runs yet.</div>
    );
  }

  return (
    <ul className="space-y-1.5">
      {runs.map((run) => {
        const tone = runTone(run.status);
        return (
          <li
            key={run.id}
            className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-white/5 bg-white/[0.02] px-2.5 py-1.5 text-caption"
          >
            <span className="inline-flex shrink-0 items-center gap-1.5">
              <StatusDot tone={tone} label={run.status} />
              <span className="font-medium text-[var(--text-primary)]">{run.status}</span>
            </span>
            <span className="text-[var(--text-secondary)]">
              {run.started_at ? formatRelativeTime(run.started_at) : "—"}
            </span>
            <span className="text-[var(--text-muted)]">
              {formatDuration(run.duration_ms)}
            </span>
            {run.bot_id ? (
              <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">{botIcon(run.bot_id)}{run.bot_id}</span>
            ) : null}
            {run.error_message ? (
              <span
                className="min-w-0 flex-1 truncate text-red-200/90"
                title={run.error_message}
              >
                {run.error_message}
              </span>
            ) : null}
            {run.result?.parameters && typeof run.result.parameters === "object" && !Array.isArray(run.result.parameters) ? (
              <details className="w-full min-w-0">
                <summary className="flex min-h-11 cursor-pointer items-center text-body text-[var(--text-secondary)] focus-visible:outline-2 focus-visible:outline-cyan-300">
                  Effective parameters for this run
                </summary>
                <ParameterValues values={run.result.parameters} />
              </details>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
