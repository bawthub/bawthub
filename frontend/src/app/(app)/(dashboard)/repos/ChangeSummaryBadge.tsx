import { describeChangeSummary, type ChangeSummary } from "./changeSummary";

/** Section-header summary: line delta plus file count, e.g. `+412 −88 · 30 files`. */
export default function ChangeSummaryBadge({
  summary,
  emphasized = false,
  className = "",
}: {
  summary: ChangeSummary;
  /** Brighter treatment for the group the diff document is scoped to. */
  emphasized?: boolean;
  className?: string;
}) {
  const hasLines = summary.files > summary.uncounted;
  return (
    <span
      title={describeChangeSummary(summary)}
      className={`flex shrink-0 items-baseline gap-1.5 whitespace-nowrap font-[family-name:'SF_Mono','Consolas',monospace] text-caption tabular-nums ${className}`}
    >
      {hasLines && (
        <span>
          <span className={emphasized ? "text-emerald-300" : "text-emerald-300/75"}>+{summary.added}</span>
          {" "}
          <span className={emphasized ? "text-rose-300" : "text-rose-300/75"}>−{summary.deleted}</span>
        </span>
      )}
      <span className={emphasized ? "text-sky-200/85" : "text-white/45"}>
        {summary.files} {summary.files === 1 ? "file" : "files"}
      </span>
    </span>
  );
}
