"use client";

import clsx from "clsx";
import { ChevronRight, Info, X } from "lucide-react";
import type { ReactNode } from "react";
import { EditorDialog } from "@/lib/ui/EditorDialog";
import { formatTokens as formatTokenLabel } from "@/lib/format";

export const formatTokens = (tokens: number): string => formatTokenLabel(tokens, { m: 1, whole: 10 });

/** Shared pieces of the Ops → Limits report: every ranked list uses the same
 * sheet, row and detail dialog, so accounts, helpers, bots and tools read alike. */

/** Each sheet is its own container: its rows fold to its width, not the page's. */
export function Sheet({ title, about, aside, label, className, children }: {
  title: string;
  /** Opens the explanation for this list. */
  about?: () => void;
  aside?: ReactNode;
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={label} className={clsx("@container min-w-0 overflow-hidden rounded-xl border border-white/10 bg-[var(--surface-0)]", className)}>
      <div className="flex min-h-12 items-center justify-between gap-2 px-3 @[28rem]:px-4">
        <div className="flex min-w-0 items-center">
          <h2 className="truncate text-body font-semibold text-white">{title}</h2>
          {about && (
            <button type="button" onClick={about} aria-label={`About ${title}`}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white/60 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 pointer-coarse:h-11 pointer-coarse:w-11">
              <Info className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
        {aside && <div className="shrink-0 text-caption text-white/65">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

const GRID = "grid w-full items-center gap-x-2 px-3 @[28rem]:gap-x-3 @[28rem]:px-4";

export function ColumnLabels({ columns, children }: { columns: string; children: ReactNode }) {
  return <div aria-hidden="true" className={clsx(GRID, columns, "min-h-7 border-t border-white/10 bg-black/15 text-caption text-white/60")}>{children}</div>;
}

/** The whole row opens its details, in a dialog or, with `expanded`, right below
 * it; `label` carries every value by name. */
export function ReportRow({ columns, label, onOpen, expanded, controls, tone, children }: {
  columns: string;
  label: string;
  onOpen: () => void;
  /** Set when the details open below the row, in the element `controls`. */
  expanded?: boolean;
  controls?: string;
  tone?: "warning" | "error";
  children: ReactNode;
}) {
  return (
    <button type="button" onClick={onOpen} aria-label={label} title={label}
      aria-haspopup={expanded === undefined ? "dialog" : undefined} aria-expanded={expanded} aria-controls={expanded ? controls : undefined}
      className={clsx(GRID, columns, expanded === undefined ? "min-h-11 text-body" : "min-h-[46px] py-1 text-label leading-tight", "group border-t border-white/[0.07] text-left text-white/85 transition-colors hover:bg-sky-300/[0.07] active:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300",
        tone === "warning" && "bg-amber-500/[0.08]", tone === "error" && "bg-red-500/[0.08]")}>
      {children}
    </button>
  );
}

export function RowChevron() {
  return <ChevronRight className="h-4 w-4 justify-self-end text-white/50 transition-transform group-aria-expanded:rotate-90" aria-hidden="true" />;
}

export function Bar({ value, max, fill = "bg-sky-500" }: { value: number; max: number; fill?: string }) {
  const width = max > 0 ? Math.min(100, Math.max(0, (100 * value) / max)) : 0;
  return (
    <span aria-hidden="true" className="block h-2 overflow-hidden rounded-sm bg-slate-400/15">
      <span className={clsx("block h-full rounded-r-sm", fill)} style={{ width: `${width}%` }} />
    </span>
  );
}

/** A bar with its number. Unknown has no bar: it is not zero. */
export function BarValue({ value, max }: { value: number | null; max: number }) {
  if (value == null) return <span className="text-right text-caption text-white/65">Unknown</span>;
  return (
    <span className="grid grid-cols-[1fr_2.75rem] items-center gap-1.5">
      <Bar value={value} max={max} />
      <span className="text-right font-semibold tabular-nums text-white">{formatTokens(value)}</span>
    </span>
  );
}

export function SheetFooter({ onClick, expanded, aside, children }: { onClick: () => void; expanded?: boolean; aside?: string; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-expanded={expanded}
      className="flex min-h-11 w-full items-center justify-between gap-3 border-t border-white/10 px-3 text-left text-caption text-cyan-200 transition-colors hover:bg-white/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300 @[28rem]:px-4">
      <span>{children}</span>
      {aside && <span className="text-right text-white/60">{aside}</span>}
    </button>
  );
}

export function SheetNote({ children, alert = false }: { children: ReactNode; alert?: boolean }) {
  return <p role={alert ? "alert" : undefined} className={clsx("border-t border-white/10 px-3 py-3 text-body @[28rem]:px-4", alert ? "text-red-300" : "text-white/65")}>{children}</p>;
}

export function DetailDialog({ title, onClose, footer, children }: { title: string; onClose: () => void; footer?: ReactNode; children: ReactNode }) {
  return (
    <EditorDialog label={title} onClose={onClose} size="compact" footer={footer}
      header={<>
        <h2 className="min-w-0 flex-1 break-words text-body font-semibold text-white">{title}</h2>
        <button type="button" onClick={onClose} aria-label="Close"
          className="flex min-h-9 min-w-9 items-center justify-center rounded-lg text-white/75 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 pointer-coarse:min-h-11 pointer-coarse:min-w-11">
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </>}>
      <div className="w-[27rem] max-w-full space-y-4 text-body leading-relaxed text-white/75">{children}</div>
    </EditorDialog>
  );
}

export type Pair = readonly [label: string, value: ReactNode];

export function Pairs({ title, rows }: { title?: string; rows: readonly Pair[] }) {
  return (
    <div>
      {title && <h3 className="mb-1 font-semibold text-white">{title}</h3>}
      <dl>
        {rows.map(([label, value]) => (
          <div key={label} className="flex min-h-9 items-center justify-between gap-4 border-b border-white/[0.07] py-1">
            <dt className="text-white/65">{label}</dt>
            <dd className="min-w-0 break-words text-right tabular-nums text-white">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export const dialogButton = "min-h-11 rounded-lg border border-white/15 px-4 text-body font-medium text-white/85 transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40";
export const dialogAccentButton = "min-h-11 rounded-lg border border-cyan-300/30 bg-cyan-500/20 px-4 text-body font-medium text-cyan-100 transition-colors hover:bg-cyan-500/30 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40";
