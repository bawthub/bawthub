import type { TaskReviewFinding, TaskReviewFindingSeverity } from "@/app/tasks/api";
import { TaskTag } from "@/app/tasks/TaskTag";
import { parseFixedRevision } from "@/lib/taskReviewRevision";
import { storedDeferral } from "@/lib/taskReviewDeferral";

/** peer-review §6 reading order: what holds the verdict first, optional polish last. */
const SEVERITY_ORDER: TaskReviewFindingSeverity[] = ["BLOCKER", "SHOULD_FIX", "QUESTION", "PRE_EXISTING", "NIT"];

const severityLabels: Record<TaskReviewFindingSeverity, { one: string; many: string; tone: string }> = {
  BLOCKER: { one: "Blocker", many: "Blockers", tone: "text-red-200" },
  SHOULD_FIX: { one: "Should-fix", many: "Should-fix", tone: "text-amber-200" },
  QUESTION: { one: "Question", many: "Questions", tone: "text-sky-200" },
  PRE_EXISTING: { one: "Pre-existing", many: "Pre-existing", tone: "text-white/70" },
  NIT: { one: "Nit", many: "Nits", tone: "text-white/60" },
};

/**
 * TASK-1615 slice 2: where a finding stands. Text, never colour alone. Absent on
 * rows written before resolutions existed, so nothing is shown for those.
 */
export function ResolutionBadge({ finding }: { finding: TaskReviewFinding }) {
  if (!finding.resolution) return null;
  // A recheck (the r2) resolves through its review; a direct resolve names its actor.
  const by = finding.resolvedByReviewId ? "by r2" : finding.resolvedByActorId ? `by ${finding.resolvedByActorId}` : null;
  const shell = "inline-flex max-w-full min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-caption leading-none";
  let content;
  let tone;
  switch (finding.resolution) {
    case "OPEN":
      {
        const deferral = storedDeferral(finding.deferral);
        return <span className={`${shell} flex-wrap border-white/15 text-white/60`}>
          Open{deferral && <> · deferred to <TaskTag shortId={deferral.taskShortId} /></>}
        </span>;
      }
    case "FIXED":
      tone = "border-emerald-300/30 text-emerald-200";
      {
        const revision = parseFixedRevision(finding.resolutionRevision);
        content = revision?.kind === "ops-catalog"
          ? <>Fixed in ops catalog <code className="inline-block max-w-32 truncate align-bottom font-mono" title={revision.slug}>{revision.slug}</code> v{revision.version} <code className="font-mono" title={revision.value}>{revision.digest.slice(0, 7)}</code><span className="sr-only">{revision.value}</span></>
          : finding.resolutionRevision
            ? <>Fixed in <code className="font-mono">{(revision?.kind === "git" ? revision.abbreviated : finding.resolutionRevision.slice(0, 7))}</code></>
            : "Fixed";
      }
      break;
    case "DEFERRED":
      tone = "border-sky-300/30 text-sky-200";
      content = finding.resolutionTask
        ? <>Deferred <span aria-hidden="true">→</span><span className="sr-only">to</span> <TaskTag shortId={finding.resolutionTask.shortId} /></>
        : "Deferred";
      break;
    case "WITHDRAWN":
      tone = "border-white/15 text-white/60";
      content = "Withdrawn";
      break;
  }
  return <span className={`${shell} ${tone}`}>{content}{by && <span className="text-white/50">{by}</span>}</span>;
}

function FindingRow({ finding }: { finding: TaskReviewFinding }) {
  const label = severityLabels[finding.severity];
  const location = finding.file ? `${finding.file}${finding.line ? `:${finding.line}` : ""}` : null;
  const deferral = storedDeferral(finding.deferral);
  return (
    <li className="min-w-0">
      <details className="group rounded-lg px-2 py-1.5 hover:bg-white/[0.03]">
        {/* 44px touch target (TASK-1615 slice 2). */}
        <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300/70">
          {/* The severity is text, never colour alone. */}
          <span className={`shrink-0 text-caption font-semibold uppercase tracking-wide ${label.tone}`}>{label.one}</span>
          <span className="min-w-0 break-words text-label text-white/90">{finding.title}</span>
          {location && <code className="min-w-0 break-all font-mono text-caption text-white/55">{location}</code>}
          <ResolutionBadge finding={finding} />
        </summary>
        <div className="mt-1.5 space-y-1.5 border-l border-white/10 pl-3 text-caption leading-relaxed text-white/75">
          <p className="whitespace-pre-wrap break-words">{finding.detail}</p>
          {finding.failureScenario && (
            <p className="whitespace-pre-wrap break-words"><span className="text-white/50">Failure scenario: </span>{finding.failureScenario}</p>
          )}
          {finding.resolutionNote && (
            <p className="whitespace-pre-wrap break-words"><span className="text-white/50">Resolution note: </span>{finding.resolutionNote}</p>
          )}
          {deferral && (
            <p className="whitespace-pre-wrap break-words">
              <span className="text-white/50">Scope ruling: </span>
              {deferral.scopeStepTitle} by {deferral.actorId}. {deferral.scopeStepNote}
            </p>
          )}
        </div>
      </details>
    </li>
  );
}

/** TASK-1615: a review's structured findings, grouped by severity. Renders nothing for reviews without any. */
export function ReviewFindings({ findings }: { findings?: TaskReviewFinding[] }) {
  if (!findings?.length) return null;
  const groups = SEVERITY_ORDER
    .map((severity) => ({ severity, items: findings.filter((finding) => finding.severity === severity) }))
    .filter((group) => group.items.length);
  return (
    <div aria-label="Review findings" className="mt-2 space-y-2">
      {groups.map(({ severity, items }) => {
        const label = severityLabels[severity];
        return (
          <section key={severity} aria-label={`${items.length} ${items.length === 1 ? label.one : label.many}`}>
            <h5 className="text-caption font-semibold uppercase tracking-[0.12em] text-white/55">
              {items.length === 1 ? label.one : label.many} <span className="text-white/40">· {items.length}</span>
            </h5>
            <ul className="mt-0.5">{items.map((finding) => <FindingRow key={finding.id} finding={finding} />)}</ul>
          </section>
        );
      })}
    </div>
  );
}
