import clsx from "clsx";
import { History, Search, Terminal, Zap } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";

import { Select } from "@/lib/ui";
import { noLongerNeeded, withdrawnByRequester } from "@/app/notifications/approvalHistory";
import { DelegatedDecisionBadge } from "@/app/chat/OpsApproverBadge";
import { useBotIcon } from "@/lib/bots/useBotIcon";

import { formatFullTimestamp, formatRelativeTime } from "@/lib/dates";
import { auditActors, filterAudit, type AuditEntry, type AuditKind } from "../_lib/audit";

const TONE: Record<string, string> = {
  ok: "bg-emerald-500/15 text-emerald-400",
  warn: "bg-sky-500/15 text-sky-400",
  bad: "bg-red-500/15 text-red-400",
  muted: "bg-white/10 text-white/45",
};

/**
 * TASK-859 — everything that went through the gate, in one list.
 *
 * Decisions and runs were on separate pages, so nobody could see the whole
 * chain: a bot asked, you tapped, a script ran, it exited 137. `buildAuditTimeline`
 * joins the pair on `approval_request_id` and this renders the result — with
 * "problems only" as a first-class filter, since the reason to open an audit
 * log is almost always that something went wrong.
 */
export default function AuditPanel({
  timeline,
  now,
}: {
  /** Already merged by the page, so the tab badge and this header agree. */
  timeline: AuditEntry[];
  now: number;
}) {
  const [kind, setKind] = useState<AuditKind | "all">("all");
  const botIcon = useBotIcon();
  const [actor, setActor] = useState("all");
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [query, setQuery] = useState("");

  const actors = useMemo(() => auditActors(timeline), [timeline]);
  const shown = useMemo(
    () => filterAudit(timeline, { kind, actor, problemsOnly, query }),
    [timeline, kind, actor, problemsOnly, query],
  );
  const problems = useMemo(() => timeline.filter((e) => e.tone === "bad").length, [timeline]);

  return (
    <div className="rounded-2xl border border-white/10 bg-black/20 p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <History className="h-4 w-4 text-white/30" />
        <h2 className="text-body font-semibold text-white">Audit</h2>
        <span className="rounded-full bg-white/10 px-2 py-0.5 text-caption font-semibold text-white/50">
          {shown.length}
          {shown.length !== timeline.length && ` of ${timeline.length}`}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-white/30" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="search subject, bot, error…"
              className="w-52 rounded-lg border border-white/10 bg-white/5 py-1 pl-7 pr-2 text-caption text-white placeholder:text-white/25 focus:border-white/25 focus:outline-none"
            />
          </label>
          <Select
            value={kind}
            onChange={(v) => setKind(v as AuditKind | "all")}
            options={[
              { value: "all", label: "All events" },
              { value: "run", label: "Runs" },
              { value: "decision", label: "Human resolutions" },
              { value: "policy_evaluation", label: "Policy evaluations (allow/deny/ask)" },
            ]}
          />
          <Select
            value={actor}
            onChange={setActor}
            options={[{ value: "all", label: "Anyone" }, ...actors.map((a) => ({ value: a, label: a, icon: botIcon(a) }))]}
          />
          <button
            type="button"
            onClick={() => setProblemsOnly((v) => !v)}
            className={clsx(
              "rounded-lg border px-2 py-1 text-caption",
              problemsOnly
                ? "border-red-500/40 bg-red-500/10 text-red-300"
                : "border-white/10 text-white/50 hover:text-white",
            )}
            title="Only failures, denials and non-zero exits"
          >
            Problems {problems > 0 && <span className="opacity-70">({problems})</span>}
          </button>
        </div>
      </div>

      <p className="mb-3 text-caption text-white/60">Filters and actor choices apply only to the loaded pages below, not the full server history. Requests and jobs are paged independently; linked records may be on other pages. Configuration revision events are available from Edit rule / Edit operation → Show revisions.</p>
      {shown.length === 0 ? (
        <div className="py-6 text-caption text-white/30">
          {timeline.length === 0 ? "No events in the loaded pages." : "No loaded events match these filters."}
        </div>
      ) : (
        <div className="space-y-1.5">
          {shown.map((e) => (
            <Row key={e.id} entry={e} now={now} icon={botIcon(e.actor)} />
          ))}
        </div>
      )}
    </div>
  );
}

function Row({ entry, now, icon }: { entry: AuditEntry; now: number; icon: ReactNode }) {
  const Icon = entry.kind === "run" ? Zap : Terminal;
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Icon className="h-3 w-3 shrink-0 text-white/25" />
        <span className="text-caption text-white/60">{entry.kind === "run" ? "Operation run" : entry.kind === "decision" ? (entry.resolvedByBot ? "Delegated resolution" : withdrawnByRequester(entry.resolvedBy) ? "Withdrawn request" : noLongerNeeded(entry.resolvedBy) ? "No longer needed" : "Human resolution") : "Policy evaluation"}</span>
        <span
          className={clsx("rounded px-1.5 py-0.5 text-caption font-semibold uppercase", TONE[entry.tone])}
        >
          {entry.outcome}
        </span>
        <span className="font-mono text-caption text-white/70">
          {icon} {entry.actor} · {entry.target}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-caption text-white/40" title={entry.subject}>
          {entry.subject}
        </span>
        {/* The join made visible: this ran BECAUSE someone approved it. */}
        {entry.resolvedBy && !entry.resolvedByBot && (
          <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-caption text-white/45">
            {withdrawnByRequester(entry.resolvedBy) ? "taken back by the bot that asked" : noLongerNeeded(entry.resolvedBy) ? "its task or chat was already over" : `${entry.request?.status || "resolved"} by ${entry.resolvedBy}`}
          </span>
        )}
        {entry.at && (
          <span
            className="shrink-0 text-caption tabular-nums text-white/35"
            title={formatFullTimestamp(entry.at)}
          >
            {formatRelativeTime(entry.at, now)}
          </span>
        )}
      </div>
      {entry.resolvedByBot && (
        <div className="mt-1.5">
          <DelegatedDecisionBadge bot={entry.resolvedByBot} approved={entry.request?.status === "approved"}
            reason={entry.resolutionMessage} />
        </div>
      )}
      {entry.error && (
        <div className="mt-1 break-all font-mono text-caption text-red-400/70">{entry.error}</div>
      )}
    </div>
  );
}
