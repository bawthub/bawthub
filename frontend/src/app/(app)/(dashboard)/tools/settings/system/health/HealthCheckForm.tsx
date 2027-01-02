"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { HeartPulse } from "lucide-react";
import clsx from "clsx";
import { Button, FormSheet, Input, Select, Textarea, useCloseEditor } from "@/lib/ui";
import { Field, ToggleRow } from "../../navigation/editorKit";
import {
  validateHealthCheckInput,
  validateTarget,
  type HealthCheckDefinition,
  type HealthCheckInput,
  type HealthCheckKind,
} from "@/lib/systemHealth";
import { fetchHealthServices } from "@/lib/systemHealthApi";

const KIND_OPTIONS: { value: HealthCheckKind; label: string }[] = [
  { value: "service", label: "Compose service" },
  { value: "http", label: "HTTP endpoint" },
  { value: "docker", label: "Legacy container name" },
  { value: "provider", label: "Provider account" },
  { value: "heartbeat", label: "Heartbeat (pinged by a job)" },
];

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** An ISO instant as a `datetime-local` value in the browser's zone, and back. */
function toLocalInput(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

const TARGET: Record<HealthCheckKind, { label: string; hint: string; placeholder: string }> = {
  // TASK-2458: alert rows are created through MCP (they need config.alert).
  alert: {
    label: "Grafana alertname *",
    hint: "Follows this Grafana alert as delivered to the bell; set up through MCP",
    placeholder: "Collector stale",
  },
  service: {
    label: "Service *",
    hint: "<compose project>.<service>; every replica counts, and the name survives a recreate",
    placeholder: "my-project.redis",
  },
  http: {
    label: "URL *",
    hint: "{llm} expands to the configured llm-bawt base URL, e.g. {llm}/v1/health/checks",
    placeholder: "http://backend:80/v1/health",
  },
  docker: {
    label: "Container name *",
    hint: "Legacy: one exact container name on this host. Prefer a Compose service.",
    placeholder: "my-project-redis-1",
  },
  provider: {
    label: "Provider id *",
    hint: "An llm-bawt provider account; configured providers get a row automatically",
    placeholder: "ollama",
  },
  heartbeat: {
    label: "Sender *",
    hint: "What pings this check, e.g. the nightly backup job",
    placeholder: "nightly backup",
  },
};

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
}

/** Add (`initial` undefined) or edit one check. Validation is the shared server validator. */
export default function HealthCheckForm({ initial, groups, saving, serverError, onSave, onClose }: {
  initial?: HealthCheckDefinition;
  groups: string[];
  saving: boolean;
  /** Save failure from the API (e.g. 409 duplicate slug). */
  serverError?: string | null;
  onSave: (input: Partial<HealthCheckInput>) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [slug, setSlug] = useState(initial?.slug ?? "");
  const [group, setGroup] = useState(initial?.group ?? groups[0] ?? "General");
  const [kind, setKind] = useState<HealthCheckKind>(initial?.kind ?? "service");
  const [target, setTarget] = useState(initial?.target ?? "");
  const [timeoutMs, setTimeoutMs] = useState(initial?.config.timeoutMs?.toString() ?? "");
  const [expectStatus, setExpectStatus] = useState(initial?.config.expectStatus?.toString() ?? "");
  const [critical, setCritical] = useState(initial?.critical ?? true);
  const [enabled, setEnabled] = useState(initial?.enabled ?? true);
  // TASK-1712 monitoring fields; anything else in the config is kept as is.
  const cfg = initial?.config ?? {};
  const [period, setPeriod] = useState(cfg.heartbeat?.periodSeconds?.toString() ?? "");
  const [grace, setGrace] = useState(cfg.heartbeat?.graceSeconds?.toString() ?? "");
  const [interval, setIntervalS] = useState(cfg.intervalSeconds?.toString() ?? "");
  const [failAfter, setFailAfter] = useState(cfg.failAfter?.toString() ?? "");
  const [recoverAfter, setRecoverAfter] = useState(cfg.recoverAfter?.toString() ?? "");
  const [wakeBy, setWakeBy] = useState<"none" | "bot" | "capability">(cfg.wake?.bot ? "bot" : cfg.wake?.capability ? "capability" : "none");
  const [wakeWho, setWakeWho] = useState(cfg.wake?.bot ?? cfg.wake?.capability ?? "");
  const [wakeUser, setWakeUser] = useState(cfg.wake?.user ?? "");
  const [runbook, setRunbook] = useState(cfg.wake?.runbook ?? "");
  const [mutedUntil, setMutedUntil] = useState(toLocalInput(cfg.mutedUntil));
  const [mDays, setMDays] = useState<number[]>(cfg.maintenance?.days ?? []);
  const [mStart, setMStart] = useState(cfg.maintenance?.start ?? "");
  const [mEnd, setMEnd] = useState(cfg.maintenance?.end ?? "");
  const [mZone, setMZone] = useState(cfg.maintenance?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [error, setError] = useState<string | null>(null);
  // Suggestions only; the field accepts any well-formed id when ops is unavailable.
  const services = useQuery({ queryKey: ["system-health", "services"], queryFn: fetchHealthServices, enabled: kind === "service", retry: false, staleTime: 30_000 });
  const targetCopy = TARGET[kind];
  const entered = JSON.stringify([name, slug, group, kind, target, timeoutMs, expectStatus, critical, enabled, period, grace, interval, failAfter,
    recoverAfter, wakeBy, wakeWho, wakeUser, runbook, mutedUntil, mDays, mStart, mEnd, mZone]);
  const [opened] = useState(entered);
  const close = useCloseEditor(entered !== opened, onClose);

  const submit = () => {
    // Keep config keys this form doesn't manage; the ones it does are rebuilt below.
    const config: Record<string, unknown> = { ...cfg };
    for (const key of ["timeoutMs", "expectStatus", "heartbeat", "intervalSeconds", "failAfter", "recoverAfter", "wake", "mutedUntil", "maintenance"]) delete config[key];
    const num = (v: string) => (v.trim() ? Number(v) : undefined);
    if (timeoutMs.trim()) config.timeoutMs = Number(timeoutMs);
    if (kind === "http" && expectStatus.trim()) config.expectStatus = Number(expectStatus);
    if (kind === "heartbeat") config.heartbeat = { periodSeconds: num(period), ...(grace.trim() ? { graceSeconds: Number(grace) } : {}) };
    if (kind !== "heartbeat" && interval.trim()) config.intervalSeconds = Number(interval);
    if (failAfter.trim()) config.failAfter = Number(failAfter);
    if (recoverAfter.trim()) config.recoverAfter = Number(recoverAfter);
    if (wakeBy !== "none") config.wake = { [wakeBy]: wakeWho.trim(), user: wakeUser.trim(), ...(runbook.trim() ? { runbook: runbook.trim() } : {}) };
    if (mutedUntil) config.mutedUntil = new Date(mutedUntil).toISOString();
    if (mDays.length || mStart || mEnd) config.maintenance = { days: mDays, start: mStart, end: mEnd, ...(mZone.trim() ? { timeZone: mZone.trim() } : {}) };
    const body: Record<string, unknown> = {
      name, group, kind, target: target.trim(), config, critical, enabled,
      ...(initial ? {} : { slug: slug || slugify(name) }),
    };
    const parsed = validateHealthCheckInput(body, Boolean(initial));
    const targetError = validateTarget(kind, target.trim());
    if (!parsed.ok) return setError(parsed.error);
    if (targetError) return setError(targetError);
    setError(null);
    onSave(parsed.value);
  };

  return (
    <FormSheet
      title={initial ? `Edit ${initial.name}` : "Add health check"}
      description="Service checks read every container of a Compose service and its healthcheck. HTTP checks need a 2xx; a {checks:[…]} JSON body becomes child rows."
      icon={<HeartPulse className="mt-1 h-5 w-5 text-emerald-300/80" />}
      onClose={close}
    >
      <form className="grid gap-4 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <Field label="Name *"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Redis" autoFocus /></Field>
        {initial ? (
          <Field label="Slug" hint="Stable id; fixed after creation."><Input value={initial.slug} disabled /></Field>
        ) : (
          <Field label="Slug" hint="Defaults to the name."><Input value={slug} onChange={(e) => setSlug(e.target.value)} placeholder={slugify(name) || "core.redis"} /></Field>
        )}
        <Field label="Group *" hint={groups.length ? `Existing: ${groups.join(", ")}` : undefined}>
          <Input value={group} onChange={(e) => setGroup(e.target.value)} list="health-groups" />
          <datalist id="health-groups">{groups.map((g) => <option key={g} value={g} />)}</datalist>
        </Field>
        <Field label="Kind *"><Select value={kind} onChange={setKind} options={KIND_OPTIONS} /></Field>
        <Field
          className="sm:col-span-2"
          label={targetCopy.label}
          hint={targetCopy.hint}
        >
          <Input value={target} onChange={(e) => setTarget(e.target.value)} placeholder={targetCopy.placeholder} list={kind === "service" ? "health-services" : undefined} />
          {kind === "service" ? <datalist id="health-services">{(services.data ?? []).map((id) => <option key={id} value={id} />)}</datalist> : null}
        </Field>
        <Field label="Timeout (ms)" hint="500–30000; default 5000"><Input type="number" inputMode="numeric" value={timeoutMs} onChange={(e) => setTimeoutMs(e.target.value)} placeholder="5000" /></Field>
        {kind === "http" ? (
          <Field label="Expected status" hint="Blank = any 2xx"><Input type="number" inputMode="numeric" value={expectStatus} onChange={(e) => setExpectStatus(e.target.value)} placeholder="200" /></Field>
        ) : <div className="hidden sm:block" />}
        {kind === "heartbeat" ? (
          <>
            <Field label="Expected every (s) *" hint="60–604800 (7 days); a ping must arrive this often"><Input type="number" inputMode="numeric" value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="3600" /></Field>
            <Field label="Grace (s)" hint="Blank = 10% of the period, at least 60"><Input type="number" inputMode="numeric" value={grace} onChange={(e) => setGrace(e.target.value)} placeholder="360" /></Field>
          </>
        ) : null}
        <h3 className="pt-2 text-caption font-semibold uppercase tracking-wider text-[var(--text-muted)] col-span-full">Monitoring</h3>
        {kind !== "heartbeat" ? (
          <Field label="Probe every (s)" hint="60–86400; blank = every health run"><Input type="number" inputMode="numeric" value={interval} onChange={(e) => setIntervalS(e.target.value)} placeholder="300" /></Field>
        ) : null}
        <Field label="Down after / up after" hint="Consecutive failures / successes; default 3 / 2">
          <div className="flex gap-2">
            <Input type="number" inputMode="numeric" aria-label="Failures before down" value={failAfter} onChange={(e) => setFailAfter(e.target.value)} placeholder="3" />
            <Input type="number" inputMode="numeric" aria-label="Successes before up" value={recoverAfter} onChange={(e) => setRecoverAfter(e.target.value)} placeholder="2" />
          </div>
        </Field>
        <Field label="When it goes down, wake">
          <Select value={wakeBy} onChange={setWakeBy} options={[{ value: "none", label: "Nobody (bell only)" }, { value: "bot", label: "A bot" }, { value: "capability", label: "Any bot with a capability" }]} />
        </Field>
        {wakeBy !== "none" ? (
          <>
            <Field label={wakeBy === "bot" ? "Bot id *" : "Capability *"} hint={wakeBy === "capability" ? "Idle holders first, e.g. coordinate" : undefined}>
              <Input value={wakeWho} onChange={(e) => setWakeWho(e.target.value)} placeholder={wakeBy === "bot" ? "helper" : "coordinate"} />
            </Field>
            <Field label="In the conversation of user *"><Input value={wakeUser} onChange={(e) => setWakeUser(e.target.value)} placeholder="user id" /></Field>
            <Field className="col-span-full" label="Runbook" hint="What the woken bot should check first"><Textarea value={runbook} onChange={(e) => setRunbook(e.target.value)} rows={2} /></Field>
          </>
        ) : null}
        <Field label="Muted until" hint="No alerts until then; recovery still clears"><Input type="datetime-local" value={mutedUntil} onChange={(e) => setMutedUntil(e.target.value)} /></Field>
        <Field label="Weekly maintenance" hint="Failures in this window don't alert">
          <div className="flex flex-wrap gap-1">
            {DAYS.map((d, i) => (
              <button key={d} type="button" aria-pressed={mDays.includes(i)} onClick={() => setMDays(mDays.includes(i) ? mDays.filter((x) => x !== i) : [...mDays, i].sort())}
                className={clsx("min-h-11 min-w-11 rounded-lg border px-2 text-caption", mDays.includes(i) ? "border-cyan-300/30 bg-cyan-400/10 text-cyan-100" : "border-white/10 bg-white/[0.04] text-white/55")}>{d}</button>
            ))}
          </div>
          <div className="mt-2 flex gap-2">
            <Input type="time" aria-label="Maintenance start" value={mStart} onChange={(e) => setMStart(e.target.value)} />
            <Input type="time" aria-label="Maintenance end" value={mEnd} onChange={(e) => setMEnd(e.target.value)} />
          </div>
          <Input className="mt-2" aria-label="Maintenance time zone" value={mZone} onChange={(e) => setMZone(e.target.value)} placeholder="UTC" />
        </Field>
        <ToggleRow checked={enabled} label="Monitored" hint="Off = skipped entirely" onChange={setEnabled} />
        <ToggleRow checked={critical} label="Critical" hint="Down makes the whole system Down; off = Degraded" onChange={setCritical} />
        {error ?? serverError ? <p role="alert" className="text-body text-red-300 sm:col-span-2">{error ?? serverError}</p> : null}
        <div className="flex justify-end gap-2 sm:col-span-2">
          <Button type="button" variant="secondary" size="lg" onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary" size="lg" loading={saving}>{initial ? "Save" : "Add check"}</Button>
        </div>
      </form>
    </FormSheet>
  );
}
