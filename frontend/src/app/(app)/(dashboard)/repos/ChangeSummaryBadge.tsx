import { describeChangeSummary, fileCountText, type ChangeSummary } from "./changeSummary";

/** Section-header summary: line delta plus file count, e.g. `+412 −88 · 30 files`. */
export default function ChangeSummaryBadge({
  summary,
  emphasized = false,
  diffs = false,
  className = "",
}: {
  summary: ChangeSummary;
  /** Brighter treatment for the group the diff document is scoped to. */
  emphasized?: boolean;
  /** Also say when a file is listed twice, wrapping if that does not fit. */
  diffs?: boolean;
  className?: string;
}) {
  const hasLines = summary.files > summary.uncounted;
  return (
    <span
      title={describeChangeSummary(summary)}
      className={`flex items-baseline gap-x-1.5 whitespace-nowrap ${diffs ? "min-w-0 flex-wrap" : "shrink-0"} font-[family-name:'SF_Mono','Consolas',monospace] text-caption tabular-nums ${className}`}
    >
      {hasLines && (
        <span>
          <span className={emphasized ? "text-emerald-300" : "text-emerald-300/75"}>+{summary.added}</span>
          {" "}
          <span className={emphasized ? "text-rose-300" : "text-rose-300/75"}>−{summary.deleted}</span>
        </span>
      )}
      <span className={emphasized ? "text-sky-200/85" : "text-white/45"}>
        {fileCountText(diffs ? summary : { files: summary.files, diffs: summary.files })}
      </span>
    </span>
  );
}
