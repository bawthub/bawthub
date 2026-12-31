import { useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import clsx from "clsx";
import type { HealthCheckChild, HealthCheckResult, HealthDeliveryItem, HealthStatus } from "@/lib/systemHealth";
import { TaskTag } from "@/app/tasks/TaskTag";
import CredentialGuide, { needsCredentialGuide } from "@/app/system/CredentialGuide";
import { formatDuration, formatRelativeTime } from "@/lib/dates";
import { checkDescription } from "./checkDescriptions";
import { isUnconfigured, partCounts, restartCount, type NoteTone, type SystemGroup, type SystemItem } from "./systemSections";
import { TaskLink } from "@/app/tasks/TaskLink";

export const STATUS_LABEL: Record<HealthStatus, string> = { ok: "OK", degraded: "Degraded", down: "Down" };
export const STATUS_TEXT: Record<HealthStatus, string> = { ok: "text-emerald-300", degraded: "text-amber-300", down: "text-red-300" };
export const STATUS_DOT: Record<HealthStatus, string> = { ok: "bg-emerald-400", degraded: "bg-amber-400", down: "bg-red-400" };
const NOTE_TEXT: Record<NoteTone, string> = { ok: "text-white/55", warn: "text-amber-300", bad: "text-red-300", muted: "text-white/45" };

/** "3d 4h", "5h 12m", "8m", "<1m" since `startedAt`; null when unknown. */
export function formatUptime(startedAt: string | null, now = Date.now()): string | null {
  const started = startedAt ? Date.parse(startedAt) : NaN;
  if (!Number.isFinite(started)) return null;
  return formatDuration(Math.max(0, (now - started) / 1000), { wholeMinutes: true });
}

/** The state word beside a name: Offline / Asleep / Not set up read calmer than OK or Down. */
export function stateWord(check: HealthCheckResult): { text: string; className: string } {
  if (isUnconfigured(check)) return { text: "Not set up", className: "text-white/50" };
  if (check.provider?.state === "offline") return { text: "Offline", className: "text-white/55" };
  if (check.asleep) return { text: "Asleep", className: "text-white/55" };
  return { text: STATUS_LABEL[check.status], className: STATUS_TEXT[check.status] };
}

/** Beside a check's state while it's muted or in maintenance hours: it still runs, but raises no alert. */
export function MutedMark({ check, className }: { check: HealthCheckResult; className?: string }) {
  return check.muted ? <span className={clsx("text-caption text-white/55", className)}>Muted</span> : null;
}

/**
 * When a check started failing, if saying so helps. A lower-bound start, or a
 * heartbeat's "no ping for 45 hours", would only repeat or contradict the reason:
 * a heartbeat fails later than its last ping, once its grace has run out.
 */
export function shownSince(check: HealthCheckResult): string | null {
  if (check.sinceAtLeast || (check.kind === "heartbeat" && /^(no ping for|never pinged)/.test(check.reason ?? ""))) return null;
  return check.since ?? null;
}

function WaitingDeliveries({ items, count }: { items: HealthDeliveryItem[]; count?: number }) {
  const total = Math.max(items.length, count ?? items.length);
  return (
    <div className="mt-2">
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
            <p className="mt-1 break-words text-body text-white/70 [overflow-wrap:anywhere]">{item.detail || item.wait.replaceAll("_", " ")}</p>
            {item.task_id ? (
              <TaskLink taskRef={item.task_id} className="mt-1 inline-flex min-h-11 max-w-full items-center rounded-md px-1 text-sky-100 hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300">
                {/^TASK-\d+$/.test(item.task_id) ? <TaskTag shortId={item.task_id} /> : <span className="break-all font-mono text-caption">Task {item.task_id}</span>}
              </TaskLink>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ChildChecks({ checks }: { checks: HealthCheckChild[] }) {
  return (
    <ul className="space-y-1.5 border-l border-white/10 pl-3">
      {checks.map((child) => (
        <li key={child.name} className="min-w-0 text-caption">
          <div className="flex items-start gap-2">
            <span aria-hidden="true" className={clsx("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", STATUS_DOT[child.status])} />
            <div className="min-w-0 flex-1">
              <span className="break-words text-white/80 [overflow-wrap:anywhere]">{child.name}</span>{" "}
              <span className={clsx("whitespace-nowrap", STATUS_TEXT[child.status])}>{STATUS_LABEL[child.status]}</span>
              {child.reason ? <p className="mt-0.5 break-words text-white/65 [overflow-wrap:anywhere]">{child.reason}</p> : null}
              {child.items?.length ? <WaitingDeliveries items={child.items} count={child.item_count} /> : null}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** "in 6 days" / "6 days ago" for an epoch-ms instant. */
function relativeDays(ms: number, now = Date.now()): string {
  const days = Math.round((ms - now) / 86_400_000);
  if (days === 0) return ms > now ? "today" : "earlier today";
  return days > 0 ? `in ${days} ${days === 1 ? "day" : "days"}` : `${-days} ${days === -1 ? "day" : "days"} ago`;
}

/** Short facts for the right side of an opened row. Never a latency. */
function itemFacts(item: SystemItem): ReactNode[] {
  const { check } = item;
  const facts: ReactNode[] = [];
  const restarts = restartCount(check);
  if (restarts > 0) facts.push(<span key="r" className="text-amber-300">{restarts} {restarts === 1 ? "restart" : "restarts"}</span>);
  const container = check.containers?.[0];
  if (check.status === "down") {
    // Uptime of a broken thing contradicts its state; say how long it's been down.
    const downFor = formatUptime(shownSince(check));
    if (downFor) facts.push(<span key="u" className="text-red-300" title={check.since ?? undefined}>down {downFor}</span>);
  } else if (container) {
    const uptime = container.state === "running" ? formatUptime(container.startedAt) : null;
    facts.push(<span key="u" title={container.startedAt ?? undefined}>{uptime ? `up ${uptime}` : container.state}</span>);
  }
  const parts = partCounts(item);
  if (parts.total) facts.push(<span key="p">{parts.ok === parts.total ? `${parts.total} parts ok` : `${parts.ok} of ${parts.total} parts ok`}</span>);
  else if (check.children?.length && !item.parts.length) {
    const ok = check.children.filter((c) => c.status === "ok").length;
    facts.push(<span key="c">{ok === check.children.length ? `${ok} parts ok` : `${ok} of ${check.children.length} parts ok`}</span>);
  }
  const expires = check.provider?.expires_at;
  if (expires && check.provider?.state !== "unconfigured") {
    facts.push(<span key="e" title={new Date(expires).toLocaleString()}>{expires > Date.now() ? "token renews" : "token renewed"} {relativeDays(expires)}</span>);
  }
  return facts;
}

/** One opened row: name, state, facts on the right, one plain line of what it is. */
export function ItemRow({ item, extra }: { item: SystemItem; extra?: ReactNode }) {
  const { check } = item;
  const word = stateWord(check);
  const facts = itemFacts(item);
  const description = checkDescription(check);
  const failingChildren = [...(check.children ?? []), ...item.parts.flatMap((p) => p.children ?? (p.status === "ok" ? [] : [{ name: p.name, status: p.status, reason: p.reason }]))]
    .filter((c) => c.status !== "ok");
  const allParts = item.parts.length || check.children?.length;
  return (
    <li className="min-w-0 py-1.5" data-health-check={check.slug}>
      <div className="flex min-w-0 items-baseline gap-2">
        <span aria-hidden="true" className={clsx("h-2 w-2 shrink-0 translate-y-[-1px] rounded-full", isUnconfigured(check) ? "border border-white/35" : STATUS_DOT[check.status])} />
        <span className="min-w-0 flex-1 break-words text-body text-[var(--text-primary)] [overflow-wrap:anywhere]">
          {check.name}
          {word.text !== "OK" ? <span className={clsx("ml-2 text-caption", word.className)}>{word.text}</span> : null}
          <MutedMark check={check} className="ml-2" />
        </span>
        {facts.length ? <span className="flex shrink-0 flex-wrap justify-end gap-x-2 text-caption tabular-nums text-white/50">{facts}</span> : null}
      </div>
      <div className="ml-4 space-y-1">
        {description ? <p className="text-caption text-white/50">{description}</p> : null}
        {check.reason && !isUnconfigured(check) ? <p className="break-words text-caption text-white/65 [overflow-wrap:anywhere]">{check.reason}</p> : null}
        {extra}
        {needsCredentialGuide(check.provider) ? <CredentialGuide provider={check.provider} compact /> : null}
        {failingChildren.length ? <ChildChecks checks={failingChildren} /> : null}
        {allParts ? <PartsList item={item} /> : null}
      </div>
    </li>
  );
}

function PartsList({ item }: { item: SystemItem }) {
  const sources = [item.check, ...item.parts].filter((c) => c.children?.length || c !== item.check);
  return (
    <details className="group/parts">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1 rounded-md text-caption text-cyan-300/90 hover:text-cyan-200 focus-visible:outline-2 focus-visible:outline-cyan-300">
        <ChevronRight className="h-3.5 w-3.5 transition-transform group-open/parts:rotate-90" aria-hidden="true" />
        All parts<span className="sr-only"> of {item.check.name}</span>
      </summary>
      <div className="space-y-2 pb-1">
        {sources.map((source) => (
          <div key={source.slug}>
            {source !== item.check ? <p className="mb-1 text-caption text-white/60">{source.name}{checkDescription(source) ? ` · ${checkDescription(source)}` : ""}<MutedMark check={source} className="ml-2" /></p> : null}
            {source.children?.length ? <ChildChecks checks={source.children} /> : <ChildChecks checks={[{ name: source.name, status: source.status, reason: source.reason }]} />}
          </div>
        ))}
      </div>
    </details>
  );
}

/** A sub-group folded to one line: chevron, name, status dots, and "N ok" or the notable thing. */
export function GroupFold({ group, open, onToggle, renderExtra }: {
  group: SystemGroup;
  open: boolean;
  onToggle: () => void;
  renderExtra?: (item: SystemItem) => ReactNode;
}) {
  return (
    <div className={clsx("border-b border-white/[0.06] last:border-b-0", open && "bg-white/[0.025]")} data-health-group={group.key}>
      <button
        type="button" aria-expanded={open} onClick={onToggle}
        className={clsx("flex min-h-11 w-full min-w-0 items-center gap-2.5 px-3 text-left hover:bg-white/[0.03] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300 @[28rem]:px-4", group.unconfigured && "text-white/50")}
      >
        <ChevronRight aria-hidden="true" className={clsx("h-4 w-4 shrink-0 text-white/40 transition-transform", open && "rotate-90")} />
        <span className="w-28 shrink-0 truncate text-body @[28rem]:w-32">{group.name}</span>
        <span aria-hidden="true" className="flex min-w-0 flex-1 flex-wrap gap-1 overflow-hidden">
          {group.items.map((item) => (
            <span key={item.check.slug} className={clsx("h-1.5 w-1.5 rounded-full", group.unconfigured ? "border border-white/35" : STATUS_DOT[item.status])} />
          ))}
        </span>
        <span className={clsx("max-w-[45%] shrink-0 truncate text-right text-caption", NOTE_TEXT[group.note.tone])} title={group.note.text}>{group.note.text}</span>
      </button>
      {open ? (
        <ul className="px-3 pb-2 pl-9 @[28rem]:pl-10 @[28rem]:pr-4">
          {group.items.map((item) => <ItemRow key={item.check.slug} item={item} extra={renderExtra?.(item)} />)}
        </ul>
      ) : null}
    </div>
  );
}

/** Watched rows: what it is, and when it last did its job instead of a latency. */
export function WatchedRow({ item }: { item: SystemItem }) {
  const { check } = item;
  const description = checkDescription(check);
  // A failing row's reason already states its time; a second, rounded copy would disagree.
  const activity = check.status !== "ok" && check.reason ? null
    : check.lastActivityAt ? `${check.kind === "heartbeat" ? "checked in" : "last update"} ${formatRelativeTime(check.lastActivityAt)}`
    : check.status === "ok" ? "answering" : null;
  return (
    <li className="min-w-0 py-1.5" data-health-check={check.slug}>
      <div className="flex min-w-0 items-baseline gap-2">
        <span aria-hidden="true" className={clsx("h-2 w-2 shrink-0 translate-y-[-1px] rounded-full", STATUS_DOT[check.status])} />
        <span className="min-w-0 flex-1 break-words text-body text-[var(--text-primary)] [overflow-wrap:anywhere]">
          {check.name}
          {check.status !== "ok" ? <span className={clsx("ml-2 text-caption", STATUS_TEXT[check.status])}>{STATUS_LABEL[check.status]}</span> : null}
          <MutedMark check={check} className="ml-2" />
        </span>
        {activity ? <span className="shrink-0 text-caption tabular-nums text-white/50" title={check.lastActivityAt ?? undefined}>{activity}</span> : null}
      </div>
      {description || (check.reason && check.status !== "ok") ? (
        <div className="ml-4 space-y-0.5">
          {description ? <p className="text-caption text-white/50">{description}</p> : null}
          {check.reason && check.status !== "ok" ? <p className="break-words text-caption text-white/65 [overflow-wrap:anywhere]">{check.reason}</p> : null}
        </div>
      ) : null}
    </li>
  );
}

/** Group open state: the operator's choice, else open exactly when something in it isn't OK. */
export function useFoldState() {
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  return {
    isOpen: (key: string, status: HealthStatus) => chosen[key] ?? status !== "ok",
    toggle: (key: string, status: HealthStatus) => setChosen((prev) => ({ ...prev, [key]: !(prev[key] ?? status !== "ok") })),
  };
}
