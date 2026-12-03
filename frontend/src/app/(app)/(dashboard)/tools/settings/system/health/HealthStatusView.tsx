import clsx from "clsx";
import type { HealthCheckChild, HealthCheckResult, HealthContainer, HealthDeliveryItem, HealthStatus } from "@/lib/systemHealth";
import { HEALTH_RANK } from "@/lib/systemHealth";
import { TaskTag } from "@/app/tasks/TaskTag";
import CredentialGuide, { needsCredentialGuide } from "@/app/system/CredentialGuide";
import { formatDuration, formatRelativeTime } from "../../../_lib/dates";

const STATUS_LABEL: Record<HealthStatus, string> = { ok: "OK", degraded: "Degraded", down: "Down" };
const STATUS_TEXT: Record<HealthStatus, string> = { ok: "text-emerald-300", degraded: "text-amber-300", down: "text-red-300" };
const STATUS_DOT: Record<HealthStatus, string> = { ok: "bg-emerald-400", degraded: "bg-amber-400", down: "bg-red-400" };
const PANE = "min-w-0 overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)]";

function WaitingDeliveries({ items, count }: { items: HealthDeliveryItem[]; count?: number }) {
  const total = Math.max(items.length, count ?? items.length);
  return (
    <div className="mt-3">
      <p className="text-caption text-white/70">
        {total > items.length ? `Showing ${items.length} of ${total}` : total} waiting {total === 1 ? "delivery" : "deliveries"}
      </p>
      <ul aria-label="Waiting deliveries" className="mt-2 space-y-2">
        {items.map((item) => (
          <li key={item.id} data-health-delivery={item.id} className="min-w-0 rounded-lg border border-white/10 bg-white/[0.02] p-3">
            <div className="break-words text-body font-medium text-white/90 [overflow-wrap:anywhere]">
              {item.target} <span className="text-white/60">←</span> {item.sender}
            </div>
            <p className={clsx("mt-1 text-caption", item.degraded ? "text-amber-300" : "text-white/70")}>
              {item.degraded ? "Needs attention" : "Waiting normally"} · {item.status} · {formatDuration(item.age_seconds)}
            </p>
            <p className="mt-1 break-words text-body text-white/70 [overflow-wrap:anywhere]">
              {item.detail || item.wait.replaceAll("_", " ")}
            </p>
            <p className="mt-2 break-words font-mono text-caption text-white/60 [overflow-wrap:anywhere]">{item.id}</p>
            {item.task_id ? (
              <a href={`/tasks/tasks/${encodeURIComponent(item.task_id)}`} className="mt-2 inline-flex min-h-11 max-w-full items-center rounded-md px-1 text-sky-100 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300">
                {/^TASK-\d+$/.test(item.task_id)
                  ? <TaskTag shortId={item.task_id} />
                  : <span className="break-all font-mono text-caption">Task {item.task_id}</span>}
              </a>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function ChildChecks({ checks }: { checks: HealthCheckChild[] }) {
  return (
    <ul className="space-y-2 border-l border-white/10 pl-3">
      {checks.map((child) => (
        <li key={child.name} className="min-w-0 text-body">
          <div className="flex items-start gap-2">
            <span aria-hidden="true" className={clsx("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", STATUS_DOT[child.status])} />
            <div className="min-w-0 flex-1">
              <span className="break-words text-white/80 [overflow-wrap:anywhere]">{child.name}</span>{" "}
              <span className={clsx("whitespace-nowrap text-caption", STATUS_TEXT[child.status])}>{STATUS_LABEL[child.status]}</span>
              {child.reason ? <p className="mt-0.5 break-words text-white/70 [overflow-wrap:anywhere]">{child.reason}</p> : null}
              {child.items?.length ? <WaitingDeliveries items={child.items} count={child.item_count} /> : null}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** "3d 4h", "5h 12m", "8m", "<1m" since `startedAt`; null when unknown. */
export function formatUptime(startedAt: string | null, now = Date.now()): string | null {
  const started = startedAt ? Date.parse(startedAt) : NaN;
  if (!Number.isFinite(started)) return null;
  return formatDuration(Math.max(0, (now - started) / 1000), { wholeMinutes: true });
}

/** TASK-1330: per container uptime, restarts and Docker health. */
function ContainerStats({ containers }: { containers: HealthContainer[] }) {
  return (
    <ul className="mt-1 space-y-0.5 text-caption text-white/60" aria-label="Containers">
      {containers.map((c) => {
        const uptime = c.state === "running" ? formatUptime(c.startedAt) : null;
        return (
          <li key={c.name} className="flex min-w-0 flex-wrap gap-x-2" data-health-container={c.name}>
            <span className="min-w-0 truncate font-mono text-white/70" title={c.name}>{c.name}</span>
            <span title={c.startedAt ?? undefined}>{uptime ? `up ${uptime}` : c.state}</span>
            {c.restartCount !== null ? (
              <span className={c.restartCount > 0 ? "text-amber-300" : undefined}>
                {c.restartCount} {c.restartCount === 1 ? "restart" : "restarts"}
              </span>
            ) : null}
            {c.health ? <span>{c.health}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

function CheckRow({ check, attention = false }: { check: HealthCheckResult; attention?: boolean }) {
  const failingChildren = check.children?.filter((child) => child.status !== "ok") ?? [];
  const healthyChildren = check.children?.filter((child) => child.status === "ok") ?? [];
  return (
    <li className="min-w-0 px-4 py-3" data-health-check={check.slug}>
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className={clsx("mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full", STATUS_DOT[check.status])} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="break-words text-body font-medium text-[var(--text-primary)] [overflow-wrap:anywhere]">{check.name}</span>
            {check.provider?.state === "offline" ? (
              // A switched-off server isn't a failure (TASK-2104).
              <span className="text-caption text-white/55">Offline</span>
            ) : check.asleep ? (
              // Stopped on purpose and wakes on next use (TASK-2327).
              <span className="text-caption text-white/55">Asleep</span>
            ) : (
              <span className={clsx("text-caption", STATUS_TEXT[check.status])}>{STATUS_LABEL[check.status]}</span>
            )}
            {!check.critical ? <span className="text-caption text-white/60">Non-critical</span> : null}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-caption text-white/60">
            {attention ? <span className="break-words [overflow-wrap:anywhere]">{check.group}</span> : null}
            {check.latencyMs !== null ? <span className="font-mono">{check.latencyMs} ms</span> : null}
            {check.since && check.status !== "ok" ? <span title={check.sinceAtLeast ? `${check.since} or earlier: already so when monitoring started` : check.since}>
              Since {check.sinceAtLeast ? "at least " : ""}{formatRelativeTime(check.since)}</span> : null}
          </div>
          {check.containers?.length ? <ContainerStats containers={check.containers} /> : null}
          {check.reason ? <p className="mt-1 break-words text-body leading-relaxed text-white/70 [overflow-wrap:anywhere]">{check.reason}</p> : null}
          {needsCredentialGuide(check.provider) ? <CredentialGuide provider={check.provider} /> : null}
          {failingChildren.length ? <div className="mt-2"><ChildChecks checks={failingChildren} /></div> : null}
          {healthyChildren.length ? (
            <details className="mt-1">
              <summary className="min-h-11 cursor-pointer content-center rounded-md text-caption text-white/70 hover:text-white/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300">
                {healthyChildren.length} healthy {healthyChildren.length === 1 ? "component" : "components"}
                <span className="sr-only"> for {check.name}</span>
              </summary>
              <ChildChecks checks={healthyChildren} />
            </details>
          ) : null}
        </div>
      </div>
    </li>
  );
}

/** Each service appears once; unhealthy components stay visible, healthy details are opt-in. */
export default function HealthStatusView({ checks }: { checks: HealthCheckResult[] }) {
  const failing = checks.filter((check) => check.status !== "ok")
    .sort((a, b) => HEALTH_RANK[b.status] - HEALTH_RANK[a.status]);
  const groups = new Map<string, HealthCheckResult[]>();
  for (const check of checks) {
    if (check.status !== "ok") continue;
    const rows = groups.get(check.group) ?? [];
    rows.push(check);
    groups.set(check.group, rows);
  }

  if (!checks.length) {
    return <p className={clsx(PANE, "p-4 text-body text-white/70")}>No health checks reported. Open Configure monitors to review what is monitored.</p>;
  }

  return (
    <div className="space-y-4">
      {failing.length ? (
        <section aria-labelledby="health-attention-heading" className={clsx(PANE, failing.some((check) => check.status === "down") ? "border-red-300/30" : "border-amber-300/30")}>
          <h3 id="health-attention-heading" className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3 text-body font-semibold text-white/90">
            Needs attention <span className="text-caption font-normal text-white/70">{failing.length} {failing.length === 1 ? "service" : "services"}</span>
          </h3>
          <ul className="divide-y divide-white/[0.06]">{failing.map((check) => <CheckRow key={check.slug} check={check} attention />)}</ul>
        </section>
      ) : null}
      {groups.size ? (
        <section aria-labelledby="health-healthy-heading" className="space-y-3">
          <h3 id="health-healthy-heading" className="text-body font-semibold text-white/80">Healthy services</h3>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] items-start gap-3">
            {[...groups].map(([group, rows]) => (
              <section key={group} aria-label={group} className={PANE}>
                <h4 className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3 text-caption font-semibold text-white/70">
                  <span className="min-w-0 break-words [overflow-wrap:anywhere]">{group}</span>
                  <span className="shrink-0 font-mono font-normal text-emerald-300">{rows.length} OK</span>
                </h4>
                <ul className="divide-y divide-white/[0.06]">{rows.map((check) => <CheckRow key={check.slug} check={check} />)}</ul>
              </section>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
