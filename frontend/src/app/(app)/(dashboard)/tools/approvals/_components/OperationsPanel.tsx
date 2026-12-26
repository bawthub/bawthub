import clsx from "clsx";
import {
  ChevronDown,
  ChevronRight,
  Pencil,
  Play,
  Plus,
  Power,
  RefreshCw,
  Sprout,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "@/lib/AppLink";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { useCachedLiveOpsJobs } from "@/app/system/useLiveOpsJobs";
import { activeOpsJobs, jobHref, operationLabel, operationPhase } from "@/app/system/liveOpsJobs";

import { Select } from "@/lib/ui";
import DeploymentSummary from "./DeploymentSummary";
import HoldsPanel from "./HoldsPanel";
import CatalogDriftPanel from "./CatalogDriftPanel";
import PolicyPreview from "./PolicyPreview";
import QuiesceJobStatus from "./QuiesceJobStatus";
import SystemFreezePanel from "./SystemFreezePanel";
import { formatFullTimestamp, formatRelativeTime } from "@/lib/dates";
import {
  JOB_STATE_COLOR,
  parseArgsSchema,
  RISK_COLOR,
  rollbackFor,
  type Hold,
  type Operation,
  type OpsJob,
  type StuckHold,
} from "@/lib/opsApi";
import { BACKENDS } from "@/lib/opsApi";

/**
 * The catalog: what a bot is allowed to ask for by name.
 *
 * Expanded rows request the authoritative Python policy preview. Empty args
 * are labeled explicitly; the Run dialog previews the operator's actual args.
 */
export default function OperationsPanel({
  operations,
  jobs,
  jobId,
  holds,
  holdsError,
  stuckHolds,
  loading,
  now,
  onNew,
  onEdit,
  onRun,
  onToggle,
  onDelete,
  onReload,
  onSeed,
}: {
  operations: Operation[];
  jobs: OpsJob[];
  jobId: string | null;
  holds: Hold[] | null;
  holdsError: string | null;
  stuckHolds: StuckHold[];
  loading: boolean;
  now: number;
  onNew: () => void;
  onEdit: (op: Operation) => void;
  onRun: (op: Operation, prefill?: Record<string, unknown>) => void;
  onToggle: (op: Operation) => void;
  onDelete: (op: Operation) => void;
  onReload: () => void;
  onSeed: () => void;
}) {
  const botIcon = useBotIcon();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [dismissedLinkedJob, setDismissedLinkedJob] = useState<string | null>(null);
  const [backend, setBackend] = useState("claude-code");
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const query = search.trim().toLowerCase();
  const filteredOperations = operations.filter((op) =>
    [op.slug, op.title, op.description].some((value) => value?.toLowerCase().includes(query)),
  );
  const lastScrolledJob = useRef<string | null>(null);
  const liveRows = useCachedLiveOpsJobs();
  const runningJobs = activeOpsJobs(liveRows);
  const requestedJob = jobId ? [...liveRows, ...jobs].find((job) => job.id === jobId) : null;
  const orphanedJob = requestedJob && !operations.some((op) => op.slug === requestedJob.operation) ? requestedJob : null;

  const jobsBySlug = useMemo(() => {
    const map = new Map<string, OpsJob[]>();
    const seen = new Set<string>();
    for (const j of [...liveRows, ...jobs]) {
      if (seen.has(j.id)) continue;
      seen.add(j.id);
      const list = map.get(j.operation) || [];
      if (list.length < 5 || j.id === jobId) list.push(j);
      map.set(j.operation, list);
    }
    return map;
  }, [jobs, liveRows, jobId]);

  useEffect(() => {
    if (!jobId || lastScrolledJob.current === jobId) return;
    const frame = requestAnimationFrame(() => {
      const row = document.getElementById(`ops-job-${jobId}`);
      if (row) { row.scrollIntoView({ block: "center", behavior: "smooth" }); lastScrolledJob.current = jobId; }
    });
    return () => cancelAnimationFrame(frame);
  }, [jobId, requestedJob, jobs]);

  return (
    <div className="space-y-2">
      {runningJobs.length > 0 && (
        <section aria-label="Operations in progress" className="rounded-xl border border-amber-300/25 bg-amber-300/[0.06] p-3">
          <h2 className="mb-2 text-caption font-semibold uppercase tracking-wider text-amber-200">In progress · {runningJobs.length}</h2>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {runningJobs.map((job) => (
              <Link key={job.id} href={jobHref(job.id)} className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-2 break-words [overflow-wrap:anywhere] rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5 text-left text-caption transition hover:bg-white/[0.07] focus-visible:outline-2 focus-visible:outline-sky-300">
                <span className="font-medium text-white/90">{operationLabel(job)}</span>
                <span className="text-amber-200/80">{operationPhase(job)}</span>
                <span className="ml-auto inline-flex items-center gap-1 text-white/50">{botIcon(job.caller?.bot_id)}{job.caller?.bot_id || job.caller?.user_id || job.caller?.actor || "system"}</span>
              </Link>
            ))}
          </div>
        </section>
      )}
      {orphanedJob && (
        <section id={`ops-job-${orphanedJob.id}`} aria-label="Operation job details" className="scroll-mt-24 rounded-xl border border-white/15 bg-white/[0.03] p-3 text-caption text-white/75">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="font-medium text-white/90">{orphanedJob.operation}</strong>
            <span className="rounded bg-white/10 px-1.5 py-0.5 uppercase">{orphanedJob.state}</span>
          </div>
          <p className="mt-1 text-white/50">This operation is no longer in the catalog. Its job remains available while active.</p>
          <div className="mt-2 font-mono break-all text-white/55">Job {orphanedJob.id}</div>
          {orphanedJob.quiesce && <QuiesceJobStatus job={orphanedJob} now={now} />}
          {orphanedJob.error_text && <p className="mt-2 text-red-300">{orphanedJob.error_text}</p>}
        </section>
      )}
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onNew}
          className="flex items-center gap-1.5 rounded-lg bg-sky-600/80 px-3 py-1.5 text-caption font-medium text-white hover:bg-sky-600"
        >
          <Plus className="h-3.5 w-3.5" /> New operation
        </button>
        <button
          type="button"
          onClick={onReload}
          className="rounded-lg border border-white/10 p-1.5 text-white/50 hover:text-white"
          title="Reload"
        >
          <RefreshCw className={clsx("h-3.5 w-3.5", loading && "animate-spin")} />
        </button>
        <button
          type="button"
          onClick={onSeed}
          className="flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1.5 text-caption text-white/60 hover:text-white"
          title="Insert any canonical seed rows that are missing. Never overwrites your edits."
        >
          <Sprout className="h-3.5 w-3.5" /> Seed
        </button>
      </div>

      <SystemFreezePanel now={now} />
      <HoldsPanel holds={holds} stuck={stuckHolds} error={holdsError} now={now} />
      <CatalogDriftPanel />

      <div role="search" aria-label="Operations catalog" className="space-y-1.5">
        <label htmlFor="operation-search" className="block text-caption font-medium text-white/75">
          Search operations
        </label>
        <div className="flex items-center gap-2">
          <input
            ref={searchInput}
            id="operation-search"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Name, identifier or description"
            aria-describedby="operation-search-count"
            className="min-h-11 min-w-0 flex-1 rounded-xl border border-white/15 bg-black/20 px-3 text-base text-white placeholder:text-white/40 focus-visible:outline-2 focus-visible:outline-sky-300"
          />
          {search && (
            <button
              type="button"
              onClick={() => { setSearch(""); searchInput.current?.focus(); }}
              className="min-h-11 rounded-xl border border-white/15 px-3 text-caption text-white/75 hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-sky-300"
            >
              Clear
            </button>
          )}
        </div>
        <p id="operation-search-count" role="status" className="text-caption text-white/60">
          {loading && operations.length === 0 ? "Loading operations…" : `${filteredOperations.length} of ${operations.length} operations`}
        </p>
      </div>

      {operations.length === 0 && !loading && (
        <div className="rounded-2xl border border-white/10 bg-black/20 px-3 py-6 text-caption text-white/30">
          The catalog is empty. Seed the defaults or write one.
        </div>
      )}
      {operations.length > 0 && filteredOperations.length === 0 && (
        <div className="rounded-2xl border border-white/10 bg-black/20 px-3 py-6 text-caption text-white/60">
          <p className="break-words [overflow-wrap:anywhere]">No operations match &ldquo;{search.trim()}&rdquo;.</p>
          <p className="mt-1">Try a different name, identifier or description, or clear the search.</p>
        </div>
      )}

      {filteredOperations.map((op) => {
        const schema = parseArgsSchema(op.args_schema_json);
        const recent = jobsBySlug.get(op.slug) || [];
        const rollbackOp = rollbackFor(op, operations);
        const open = expanded === op.slug || (requestedJob?.operation === op.slug && dismissedLinkedJob !== jobId);
        return (
          <div
            key={op.id}
            className={clsx(
              "rounded-2xl border p-3",
              op.enabled ? "border-white/10 bg-white/[0.03]" : "border-white/[0.06] bg-black/20",
            )}
          >
            <div className="flex flex-wrap items-center gap-2">
              {/* The whole header expands the row; the actions beside it are
                  separate buttons, not nested in this one. */}
              <button
                type="button"
                onClick={() => {
                  setExpanded(open ? null : op.slug);
                  if (open && jobId) setDismissedLinkedJob(jobId);
                }}
                aria-expanded={open}
                className="-m-1.5 flex min-h-11 min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl p-1.5 text-left hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-sky-300 sm:min-h-0"
              >
                {open ? <ChevronDown className="h-4 w-4 shrink-0 text-white/50" /> : <ChevronRight className="h-4 w-4 shrink-0 text-white/50" />}
                <span
                  className={clsx("h-1.5 w-1.5 shrink-0 rounded-full", op.enabled ? "bg-emerald-400" : "bg-white/20")}
                  title={op.enabled ? "enabled" : "disabled"}
                />
                <span className={clsx("font-mono text-caption", op.enabled ? "text-white/85" : "text-white/40")}>
                  {op.slug}
                </span>
                <span className="text-caption text-white/45">{op.title}</span>
                <span
                  className={clsx(
                    "rounded px-1.5 py-0.5 text-caption font-semibold uppercase",
                    RISK_COLOR[op.risk_level || "low"],
                  )}
                >
                  {op.risk_level}
                </span>
              </button>
              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={!op.enabled}
                  onClick={() => onRun(op)}
                  className={clsx(
                    "flex items-center gap-1 rounded-lg px-2.5 py-1 text-caption font-medium",
                    op.enabled
                      ? "bg-emerald-600/80 text-white hover:bg-emerald-600"
                      : "cursor-not-allowed bg-white/[0.06] text-white/25",
                  )}
                  title={op.enabled ? "Run now" : "Operation is disabled"}
                >
                  <Play className="h-3 w-3" /> Run
                </button>
                <button
                  type="button"
                  onClick={() => onToggle(op)}
                  className="rounded-lg border border-white/15 p-1 text-white/50 hover:text-white"
                  title={op.enabled ? "Disable" : "Enable"}
                >
                  <Power className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onEdit(op)}
                  className="rounded-lg border border-white/15 p-1 text-white/50 hover:text-white"
                  title="Edit"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(op)}
                  className="rounded-lg border border-white/15 p-1 text-white/40 hover:text-red-400"
                  title="Remove from catalog"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>

            <p className="mt-2 pl-6 text-caption text-white/60">Expand for a server policy preview with empty args; use Run to preview actual args.</p>

            {open && (
              <div className="mt-3 space-y-3 border-t border-white/[0.06] pl-6 pt-3">
                {op.description && <p className="text-caption text-white/50">{op.description}</p>}
                <label className="block text-caption text-white/60">Preview backend
                  <Select value={backend} onChange={setBackend} options={BACKENDS.filter((b) => b !== "*").map((value) => ({ value, label: value }))} />
                </label>
                <PolicyPreview input={{ backend, tool_name: "ops_run", tool_input: { operation: op.slug, args: {} } }} />
                <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-caption text-white/40">
                  <span>executor: {op.executor_kind}</span>
                  <span>host metadata (not applied): {op.target_host || "none"}</span>
                  <span>timeout: {op.timeout_seconds}s</span>
                  {op.start_delay_seconds > 0 && <span>delay: {op.start_delay_seconds}s</span>}
                  {op.quiesce_enabled && <span className="text-amber-300/80">quiesce: on ({op.quiesce_timeout_seconds}s)</span>}
                  <span>v{op.version}</span>
                </div>
                {schema.properties && Object.keys(schema.properties).length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-caption uppercase tracking-wide text-white/30">args</span>
                    {Object.entries(schema.properties).map(([k, spec]) => (
                      <span
                        key={k}
                        className="rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-caption text-white/55"
                        title={spec.enum ? spec.enum.join(" | ") : spec.type}
                      >
                        {k}
                        {spec.enum ? `: ${spec.enum.length} choices` : `: ${spec.type || "any"}`}
                      </span>
                    ))}
                  </div>
                )}
                <div>
                  <div className="mb-1 text-caption uppercase tracking-wide text-white/30">recent runs</div>
                  {recent.length === 0 ? (
                    <div className="text-caption text-white/30">No runs in the loaded job page; see Audit for older pages.</div>
                  ) : (
                    <div className="space-y-1">
                      {recent.map((j) => (
                        <div key={j.id} id={`ops-job-${j.id}`} className="flex flex-wrap items-center gap-2 scroll-mt-24">
                          <span
                            className={clsx(
                              "rounded px-1.5 py-0.5 text-caption font-semibold uppercase",
                              JOB_STATE_COLOR[j.state] || "bg-white/10 text-white/50",
                            )}
                          >
                            {j.state}
                          </span>
                          <span className="font-mono text-caption text-white/40">
                            {JSON.stringify(j.args)}
                          </span>
                          {j.caller?.bot_id && (
                            <span className="inline-flex items-center gap-1 text-caption text-white/35">{botIcon(j.caller.bot_id)}{j.caller.bot_id}</span>
                          )}
                          {j.submitted_at && (
                            <span
                              className="ml-auto text-caption tabular-nums text-white/30"
                              title={formatFullTimestamp(j.submitted_at)}
                            >
                              {formatRelativeTime(j.submitted_at, now)}
                            </span>
                          )}
                          {j.error_text && (
                            <span className="w-full font-mono text-caption text-red-400/70">
                              {j.error_text}
                            </span>
                          )}
                          {j.quiesce && <QuiesceJobStatus job={j} now={now} />}
                          {j.deployment && (
                            <DeploymentSummary
                              job={j}
                              deployment={j.deployment}
                              onRollback={rollbackOp ? (id) => onRun(rollbackOp, { deploy_job_id: id }) : undefined}
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
