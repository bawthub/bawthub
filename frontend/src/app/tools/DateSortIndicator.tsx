import { ArrowDown, ArrowUp } from "lucide-react";

export type DateSortDirection = "asc" | "desc";

export default function DateSortIndicator({
  direction = "desc",
  className = "",
  onToggle,
}: {
  direction?: DateSortDirection;
  className?: string;
  onToggle?: () => void;
}) {
  const ascending = direction === "asc";
  const label = ascending ? "Sorted by date, oldest first" : "Sorted by date, newest first";
  const nextLabel = ascending ? "Click to sort newest first" : "Click to sort oldest first";

  const content = (
    <>
      <ArrowUp className={`h-2.5 w-2.5 ${ascending ? "text-cyan-100/80" : "text-white/30"}`} />
      <ArrowDown className={`h-2.5 w-2.5 ${ascending ? "text-white/30" : "text-cyan-100/80"}`} />
    </>
  );

  const baseClassName = `inline-flex items-center gap-0.5 rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-caption text-white/45 ${className}`;

  if (onToggle) {
    return (
      <button
        type="button"
        onClick={onToggle}
        title={`${label}. ${nextLabel}.`}
        aria-label={`${label}. ${nextLabel}.`}
        className={`${baseClassName} transition-colors hover:border-cyan-200/30 hover:text-white/70`}
      >
        {content}
      </button>
    );
  }

  return (
    <span title={label} aria-label={label} className={baseClassName}>
      {content}
    </span>
  );
}
