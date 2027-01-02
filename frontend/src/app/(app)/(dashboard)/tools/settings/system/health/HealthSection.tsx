"use client";

import { failureShownByCaller } from "@/lib/backgroundRequest";
import { confirmAction } from "@/lib/ui/confirmAction";
import { useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellOff, KeyRound, Pencil, Plus, RotateCcw, Settings2, Trash2 } from "lucide-react";
import clsx from "clsx";
import { Badge, Button, FormSheet, Notice } from "@/lib/ui";
import { IconButton, SheetIcon } from "../../navigation/editorKit";
import HealthCheckForm from "./HealthCheckForm";
import {
  createHealthCheck, deleteHealthCheck, fetchHealthChecks, fetchSystemHealth,
  HEALTH_CHECKS_QUERY_KEY, HEALTH_QUERY_KEY, restoreDefaultHealthChecks, rotateHeartbeatToken, updateHealthCheck,
} from "./api";
import type { HealthCheckDefinition, HealthCheckInput } from "@/lib/systemHealth";
import SystemOverview from "./SystemOverview";

import { useInstallFeature } from "@/app/installCapabilitiesQuery";
import { useSystemHealth } from "@/app/system/useSystemHealth";
import { copyToClipboard } from "@/lib/clipboard";
import { notifyActionFailure } from "@/lib/notifications/notifyRequestFailure";
import LoadError from "../../../_components/LoadError";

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
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <Notice tone="warning" size="sm" className="mt-2">
      <p>Point the job at this URL (POST). The token is shown only now; rotating again replaces it.</p>
      <code className="mt-1 block break-all font-mono text-white/80">{url}</code>
      <div className="mt-2 flex gap-2">
        <Button size="lg" variant="secondary" onClick={() => void copyToClipboard(url).then((ok) => setCopy(ok ? "copied" : "failed"))}>{copy === "copied" ? "Copied" : "Copy"}</Button>
        <Button size="lg" variant="secondary" onClick={onDone}>Done</Button>
      </div>
      {copy === "failed" ? <p role="status" className="mt-2">Couldn&apos;t copy automatically. Select and copy it.</p> : null}
    </Notice>
  );
}

const mutedLabel = (check: HealthCheckDefinition) => {
  const until = check.config.mutedUntil ? Date.parse(check.config.mutedUntil) : NaN;
  return until > Date.now() ? `Muted until ${new Date(until).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}` : null;
};

function ConfigureView({ onEdit }: { onEdit: (check: HealthCheckDefinition) => void }) {
  const queryClient = useQueryClient();
  const checks = useQuery({ queryKey: HEALTH_CHECKS_QUERY_KEY, queryFn: () => fetchHealthChecks(failureShownByCaller()) });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: HEALTH_QUERY_KEY });
  // Shown on the monitor it happened to: on a wide screen notifications sit behind this sheet.
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null);
  const clear = () => setFailed(null);
  const patch = useMutation({
    onMutate: clear,
    mutationFn: ({ id, value }: { id: string; value: Partial<HealthCheckInput> }) => updateHealthCheck(id, value),
    onError: (error, { id }) => setFailed({ id, text: `Couldn't change this monitor: ${error.message}` }),
    onSettled: invalidate,
  });
  const remove = useMutation({
    onMutate: clear,
    mutationFn: deleteHealthCheck,
    onError: (error, id) => setFailed({ id, text: `Couldn't delete this monitor: ${error.message}` }),
    onSettled: invalidate,
  });
  const [ping, setPing] = useState<{ id: string; url: string } | null>(null);
  const rotate = useMutation({
    onMutate: clear,
    mutationFn: rotateHeartbeatToken,
    onSuccess: (r, id) => setPing({ id, url: `${window.location.origin}${r.pingPath}?token=${encodeURIComponent(r.token)}` }),
    onError: (error, id) => setFailed({ id, text: `Couldn't replace the ping token: ${error.message}` }),
  });

  if (checks.isLoading) return <div className={clsx(PANE, "h-48 animate-pulse")} />;
  return (
    <div className="space-y-3">
      <LoadError what="Monitors" load={checks} />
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
                  {failed?.id === check.id ? <p role="alert" className="mt-1 text-caption text-red-300">{failed.text}</p> : null}
                  {ping?.id === check.id ? <PingUrl url={ping.url} onDone={() => setPing(null)} /> : null}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <SwitchPill label="Monitored" checked={check.enabled} onChange={() => patch.mutate({ id: check.id, value: { enabled: !check.enabled } })} />
                  <SwitchPill label="Critical" checked={check.critical} disabled={!check.enabled} onChange={() => patch.mutate({ id: check.id, value: { critical: !check.critical } })} />
                  {check.kind === "heartbeat" ? (
                    <IconButton label={`New ping token for ${check.name}`} onClick={async () => {
                      if (await confirmAction({
                        title: `Issue a new ping token for “${check.name}”?`,
                        description: "The old one stops working.",
                        confirmLabel: "Replace token",
                        tone: "warn",
                      })) rotate.mutate(check.id);
                    }}><KeyRound className="h-4 w-4" /></IconButton>
                  ) : null}
                  <IconButton label={`Edit ${check.name}`} onClick={() => onEdit(check)}><Pencil className="h-4 w-4" /></IconButton>
                  <IconButton label={`Delete ${check.name}`} danger onClick={async () => {
                    if (await confirmAction({ title: `Delete the “${check.name}” check?`, confirmLabel: "Delete check" })) remove.mutate(check.id);
                  }}><Trash2 className="h-4 w-4" /></IconButton>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Settings → System (TASK-3140): the sorted overview from GET /api/system/health plus its check configuration. */
export default function HealthSection({ llmExtra, maintenance, readOnly = false }: { llmExtra?: ReactNode; maintenance: ReactNode; readOnly?: boolean }) {
  const servicesPage = useInstallFeature("ops") !== "off";
  const queryClient = useQueryClient();
  const [configuring, setConfiguring] = useState(false);
  const [editing, setEditing] = useState<HealthCheckDefinition | "new" | null>(null);
  const health = useSystemHealth();
  const definitions = useQuery({ queryKey: HEALTH_CHECKS_QUERY_KEY, queryFn: () => fetchHealthChecks(), enabled: editing !== null });
  const groups = useMemo(() => [...new Set((definitions.data ?? []).map((c) => c.group))], [definitions.data]);
  const invalidate = () => queryClient.invalidateQueries({ queryKey: HEALTH_QUERY_KEY });
  const save = useMutation({
    mutationFn: (input: Partial<HealthCheckInput>) =>
      editing && editing !== "new" ? updateHealthCheck(editing.id, input) : createHealthCheck(input),
    onSuccess: () => setEditing(null),
    onSettled: invalidate,
  });
  const restore = useMutation({
    mutationFn: restoreDefaultHealthChecks,
    onSettled: invalidate,
  });
  // Checks run on the server's timer; this is the one explicit "run now" (TASK-2104).
  const checkNow = useMutation({
    mutationFn: () => fetchSystemHealth(true),
    onSuccess: (data) => queryClient.setQueryData(HEALTH_QUERY_KEY, data),
    onError: (error) => notifyActionFailure(error, "Couldn't run the checks"),
  });
  const openEditor = (target: HealthCheckDefinition | "new") => { save.reset(); setEditing(target); };

  return (
    <>
      <SystemOverview
        payload={health.data}
        loading={health.isLoading}
        error={health.error}
        onRetry={() => void health.refetch()}
        retrying={health.isFetching}
        checking={checkNow.isPending}
        onCheckNow={() => checkNow.mutate()}
        onConfigure={readOnly ? undefined : () => { restore.reset(); setConfiguring(true); }}
        servicesPage={servicesPage}
        llmExtra={llmExtra}
        maintenance={maintenance}
      />

      {configuring ? (
        <FormSheet
          title="Configure monitors"
          description="Toggle what's monitored and what counts as critical. Changes apply immediately."
          icon={<SheetIcon><Settings2 className="h-5 w-5" /></SheetIcon>}
          toolbar={
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="lg" onClick={() => openEditor("new")}><Plus className="h-4 w-4" />Add check</Button>
              <Button variant="secondary" size="lg" loading={restore.isPending} onClick={() => restore.mutate()} title="Re-add any deleted default checks"><RotateCcw className="h-4 w-4" />Restore defaults</Button>
              {restore.data ? <span className="text-caption text-[var(--text-muted)]">Restored {restore.data.restored} default check(s).</span> : null}
              {restore.error ? <span role="alert" className="text-caption text-red-300">Couldn&apos;t restore defaults: {restore.error.message}</span> : null}
            </div>
          }
          onClose={() => setConfiguring(false)}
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
    </>
  );
}
