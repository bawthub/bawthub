"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellOff, KeyRound, Pencil, Plus, RefreshCw, RotateCcw, Settings2, Trash2 } from "lucide-react";
import clsx from "clsx";
import { Badge, Button, FormSheet } from "@/lib/ui";
import type { BadgeTone } from "@/lib/ui";
import { IconButton, SheetIcon } from "../../navigation/editorKit";
import { formatRelativeTime } from "../../../_lib/dates";
import HealthCheckForm from "./HealthCheckForm";
import {
  createHealthCheck, deleteHealthCheck, fetchHealthChecks, fetchSystemHealth,
  HEALTH_CHECKS_QUERY_KEY, HEALTH_QUERY_KEY, restoreDefaultHealthChecks, rotateHeartbeatToken, updateHealthCheck,
} from "./api";
import type { HealthCheckDefinition, HealthCheckInput, HealthStatus } from "@/lib/systemHealth";
import HealthStatusView from "./HealthStatusView";

import { useSystemHealth } from "@/lib/useSystemHealth";
const STATUS_TONE: Record<HealthStatus, BadgeTone> = { ok: "good", degraded: "warn", down: "bad" };
const PANE = "overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)]";
const PANE_HEADING = "flex items-center justify-between border-b border-[var(--border-default)]/60 px-4 py-2 text-caption font-semibold uppercase tracking-wider text-[var(--text-muted)]";

function groupBy<T extends { group: string }>(items: T[]): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const item of items) map.set(item.group, [...(map.get(item.group) ?? []), item]);
  return [...map.entries()];
}

/** Compact 44px on/off pill for dense config rows (ToggleRow is a full-width settings row). */
function SwitchPill({ label, checked, disabled, onChange }: { label: string; checked: boolean; disabled?: boolean; onChange: () => void }) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={onChange}
      className={clsx(
        "inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 text-caption transition-colors disabled:cursor-not-allowed disabled:opacity-40",
        checked ? "border-cyan-300/30 bg-cyan-400/10 text-cyan-100" : "border-white/10 bg-white/[0.04] text-white/55 hover:text-white/75",
      )}
    >
      <span aria-hidden="true" className={clsx("h-2 w-2 rounded-full", checked ? "bg-cyan-300" : "bg-white/25")} />
      {label}
    </button>
  );
}

/** A heartbeat's ping URL with its new token: shown once, right after rotation. */
function PingUrl({ url, onDone }: { url: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2 rounded-lg border border-amber-300/25 bg-amber-400/10 p-2 text-caption text-amber-100">
      <p>Point the job at this URL (POST). The token is shown only now; rotating again replaces it.</p>
      <code className="mt-1 block break-all font-mono text-white/80">{url}</code>
      <div className="mt-2 flex gap-2">
        <Button size="lg" variant="secondary" onClick={() => { void navigator.clipboard?.writeText(url); setCopied(true); }}>{copied ? "Copied" : "Copy"}</Button>
        <Button size="lg" variant="ghost" onClick={onDone}>Done</Button>
      </div>
    </div>
  );
}

const mutedLabel = (check: HealthCheckDefinition) => {
  const until = check.config.mutedUntil ? Date.parse(check.config.mutedUntil) : NaN;
  return until > Date.now() ? `Muted until ${new Date(until).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}` : null;
};

function ConfigureView({ onEdit }: { onEdit: (check: HealthCheckDefinition) => void }) {
  const queryClient = useQueryClient();
  const checks = useQuery({ queryKey: HEALTH_CHECKS_QUERY_KEY, queryFn: fetchHealthChecks });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: HEALTH_QUERY_KEY });
  const patch = useMutation({
    mutationFn: ({ id, value }: { id: string; value: Partial<HealthCheckInput> }) => updateHealthCheck(id, value),
    onSettled: invalidate,
  });
  const remove = useMutation({ mutationFn: deleteHealthCheck, onSettled: invalidate });
  const [ping, setPing] = useState<{ id: string; url: string } | null>(null);
  const rotate = useMutation({
    mutationFn: rotateHeartbeatToken,
    onSuccess: (r, id) => setPing({ id, url: `${window.location.origin}${r.pingPath}?token=${encodeURIComponent(r.token)}` }),
  });

  if (checks.isLoading) return <div className={clsx(PANE, "h-48 animate-pulse")} />;
  if (checks.error) return <p role="alert" className="text-body text-red-300">{checks.error.message}</p>;
  const error = patch.error ?? remove.error ?? rotate.error;
  return (
    <div className="space-y-3">
      {error ? <p role="alert" className="text-body text-red-300">{error.message}</p> : null}
      {groupBy(checks.data ?? []).map(([group, rows]) => (
        <section key={group} aria-label={group} className={PANE}>
          <h3 className={PANE_HEADING}>{group}</h3>
          <ul className="divide-y divide-white/[0.05]">
            {rows.map((check) => (
              <li key={check.id} className={clsx("flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:px-4", !check.enabled && "opacity-55")}>
                <div className="min-w-0 flex-1">
                  <div className="text-body font-medium text-[var(--text-primary)]">{check.name}</div>
                  <div className="break-all font-mono text-caption text-white/45">{check.kind === "docker" ? "legacy container" : check.kind} · {check.target}</div>
                  {mutedLabel(check) ? <Badge tone="warn" size="sm" className="mt-1"><BellOff className="h-3 w-3" />{mutedLabel(check)}</Badge> : null}
                  {ping?.id === check.id ? <PingUrl url={ping.url} onDone={() => setPing(null)} /> : null}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <SwitchPill label="Monitored" checked={check.enabled} onChange={() => patch.mutate({ id: check.id, value: { enabled: !check.enabled } })} />
                  <SwitchPill label="Critical" checked={check.critical} disabled={!check.enabled} onChange={() => patch.mutate({ id: check.id, value: { critical: !check.critical } })} />
                  {check.kind === "heartbeat" ? (
                    <IconButton label={`New ping token for ${check.name}`} onClick={() => { if (window.confirm(`Issue a new ping token for "${check.name}"? The old one stops working.`)) rotate.mutate(check.id); }}><KeyRound className="h-4 w-4" /></IconButton>
                  ) : null}
                  <IconButton label={`Edit ${check.name}`} onClick={() => onEdit(check)}><Pencil className="h-4 w-4" /></IconButton>
                  <IconButton label={`Delete ${check.name}`} danger onClick={() => { if (window.confirm(`Delete the "${check.name}" check?`)) remove.mutate(check.id); }}><Trash2 className="h-4 w-4" /></IconButton>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Settings → System health: the aggregate from GET /api/system/health plus its check configuration. */
export default function HealthSection() {
  const queryClient = useQueryClient();
  const [configuring, setConfiguring] = useState(false);
  const [editing, setEditing] = useState<HealthCheckDefinition | "new" | null>(null);
  const health = useSystemHealth();
  const definitions = useQuery({ queryKey: HEALTH_CHECKS_QUERY_KEY, queryFn: fetchHealthChecks, enabled: editing !== null });
  const groups = useMemo(() => [...new Set((definitions.data ?? []).map((c) => c.group))], [definitions.data]);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: HEALTH_QUERY_KEY });
  const save = useMutation({
    mutationFn: (input: Partial<HealthCheckInput>) =>
      editing && editing !== "new" ? updateHealthCheck(editing.id, input) : createHealthCheck(input),
    onSuccess: () => setEditing(null),
    onSettled: invalidate,
  });
  const restore = useMutation({ mutationFn: restoreDefaultHealthChecks, onSettled: invalidate });
  // Checks run on the server's timer; this is the one explicit "run now" (TASK-2104).
  const checkNow = useMutation({
    mutationFn: () => fetchSystemHealth(true),
    onSuccess: (data) => queryClient.setQueryData(HEALTH_QUERY_KEY, data),
  });
  const openEditor = (target: HealthCheckDefinition | "new") => { save.reset(); setEditing(target); };
  const payload = health.data;

  return (
    <section aria-labelledby="health-heading" className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 id="health-heading" className="text-body font-semibold text-[var(--text-primary)]">Monitors</h2>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-2 text-body text-white/70">
            {payload ? (
              <>
                <Badge tone={health.view.status === "unknown" ? "warn" : STATUS_TONE[payload.status]} size="md">{health.view.label}</Badge>
                <span>{health.view.status === "unknown" ? "Last report: " : ""}{payload.summary.ok} ok · {payload.summary.degraded} degraded · {payload.summary.down} down</span>
                <span>checked {formatRelativeTime(payload.checkedAt)}</span>
              </>
            ) : health.isLoading ? <span>Checking…</span> : null}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="lg" disabled={checkNow.isPending} onClick={() => checkNow.mutate()}>
            <RefreshCw className={clsx("h-4 w-4", checkNow.isPending && "animate-spin")} />Check now
          </Button>
          <Button variant="secondary" size="lg" onClick={() => { restore.reset(); setConfiguring(true); }}><Settings2 className="h-4 w-4" />Configure monitors</Button>
        </div>
      </div>

      {health.error ? (
        <p role="alert" className="rounded-xl border border-red-300/25 bg-red-400/10 px-3 py-2 text-body text-red-200">
          Health endpoint unreachable: {health.error.message}
        </p>
      ) : null}
      {payload ? (
        <HealthStatusView checks={payload.checks} />
      ) : health.isLoading ? (
        <div className="grid gap-3 lg:grid-cols-2">{[0, 1, 2, 3].map((i) => <div key={i} className={clsx(PANE, "h-40 animate-pulse")} />)}</div>
      ) : null}

      {configuring ? (
        <FormSheet
          title="Configure monitors"
          description="Toggle what's monitored and what counts as critical. Changes apply immediately."
          icon={<SheetIcon><Settings2 className="h-5 w-5" /></SheetIcon>}
          toolbar={
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="lg" onClick={() => openEditor("new")}><Plus className="h-4 w-4" />Add check</Button>
              <Button variant="ghost" size="lg" loading={restore.isPending} onClick={() => restore.mutate()} title="Re-add any deleted default checks"><RotateCcw className="h-4 w-4" />Restore defaults</Button>
              {restore.data ? <span className="text-caption text-[var(--text-muted)]">Restored {restore.data.restored} default check(s).</span> : null}
            </div>
          }
          // Escape reaches every open sheet; while the edit form is on top, only it should close.
          onClose={() => { if (!editing) setConfiguring(false); }}
        >
          <ConfigureView onEdit={openEditor} />
        </FormSheet>
      ) : null}

      {editing ? (
        <HealthCheckForm
          key={editing === "new" ? "new" : editing.id}
          initial={editing === "new" ? undefined : editing}
          groups={groups}
          saving={save.isPending}
          serverError={save.error?.message ?? null}
          onSave={(input) => save.mutate(input)}
          onClose={() => { setEditing(null); save.reset(); }}
        />
      ) : null}
    </section>
  );
}
