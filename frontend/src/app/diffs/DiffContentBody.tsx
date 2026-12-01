"use client";

import { useMemo, useState, type ReactNode } from "react";
import { AlertTriangle, FileWarning, RotateCw } from "lucide-react";
import DiffView from "@/lib/DiffView";
import type { DiffOwnership } from "./attribution";
import { LARGE_DIFF_CHANGED_LINES } from "./document";
import { measureDiff } from "./diffMetrics";
import type { FileDiffContent } from "./types";

/**
 * Single-file content states for the continuous document sections. Rendering is delegated to lib/DiffView in its
 * uncapped ("fullscreen") mode, so the body flows naturally and never owns a
 * vertical scroll region of its own.
 */
export interface DiffContentBodyProps {
  diff?: FileDiffContent;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  ownership?: DiffOwnership;
  sideBySide: boolean;
  lineWrap: boolean;
  /** Known changed-line count (adds + dels) — skips a second full diff pass. */
  changedLinesHint?: number | null;
  /** Descriptor says no bytes were captured (content-less snapshot). */
  noContent?: boolean;
  /** Descriptor-level binary flag (known before any fetch). */
  binaryHint?: boolean;
  /** Continuous document: bare DiffView, compact state panels. */
  embedded?: boolean;
}

function StatePanel({ tone = "muted", children }: { tone?: "muted" | "error" | "warn"; children: ReactNode }) {
  const toneClass = tone === "error" ? "text-rose-200" : tone === "warn" ? "text-amber-100/80" : "text-white/55";
  return (
    <div role={tone === "error" ? "alert" : undefined} className={`flex min-h-16 flex-wrap items-center justify-center gap-2 px-4 py-4 text-center text-body ${toneClass}`}>
      {children}
    </div>
  );
}

export default function DiffContentBody({
  diff,
  loading = false,
  error,
  onRetry,
  ownership,
  sideBySide,
  lineWrap,
  changedLinesHint,
  noContent = false,
  binaryHint = false,
  embedded = false,
}: DiffContentBodyProps) {
  const renderable = diff && !diff.binary && !diff.unchanged ? diff : null;
  const changedLines = useMemo(() => {
    if (!renderable) return 0;
    if (changedLinesHint != null) return changedLinesHint;
    return measureDiff(renderable.oldText, renderable.newText).changedLines;
  }, [changedLinesHint, renderable]);

  if (binaryHint || diff?.binary) {
    return <StatePanel><FileWarning aria-hidden className="h-4 w-4" />Binary file — no text diff available</StatePanel>;
  }
  if (noContent) {
    return <StatePanel>No content was captured for this change</StatePanel>;
  }
  if (error != null && !diff) {
    return (
      <StatePanel tone="error">
        <AlertTriangle aria-hidden className="h-4 w-4" />
        <span>{error instanceof Error ? error.message : "Failed to load diff"}</span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-md border border-white/15 px-3 text-body text-white/80 hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
          >
            <RotateCw aria-hidden className="h-4 w-4" />Retry
          </button>
        )}
      </StatePanel>
    );
  }
  if (loading && !diff) {
    return (
      <div aria-busy="true" className="space-y-2 px-3 py-4">
        <span className="sr-only">Loading diff…</span>
        <div className="h-3 w-3/4 animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none" />
        <div className="h-3 w-1/2 animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none" />
        <div className="h-3 w-2/3 animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none" />
      </div>
    );
  }
  if (diff?.unchanged) {
    return <StatePanel>No content changes (mode or metadata only)</StatePanel>;
  }
  if (!renderable) return null;

  return (
    <>
      {renderable.truncated && (
        <div className={`${embedded ? "mx-2 my-2" : "mb-2"} rounded-md border border-amber-400/20 bg-amber-400/10 px-2 py-1 text-caption text-amber-200`}>
          File truncated at 1 MB per side — changes beyond that point are not shown
        </div>
      )}
      {changedLines > LARGE_DIFF_CHANGED_LINES ? (
        <LargeDiffGate
          diff={renderable}
          changedLines={changedLines}
          sideBySide={sideBySide}
          lineWrap={lineWrap}
          ownership={ownership}
          embedded={embedded}
        />
      ) : (
        <DiffView
          oldValue={renderable.oldText}
          newValue={renderable.newText}
          fullscreen
          sideBySide={sideBySide}
          collapseContext
          lineWrap={lineWrap}
          ownership={ownership}
          bare={embedded}
        />
      )}
    </>
  );
}

function LargeDiffGate({
  diff,
  changedLines,
  sideBySide,
  lineWrap,
  ownership,
  embedded,
}: {
  diff: FileDiffContent;
  changedLines: number;
  sideBySide: boolean;
  lineWrap: boolean;
  ownership?: DiffOwnership;
  embedded: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  if (!expanded) {
    return (
      <button
        type="button"
        onClick={() => setExpanded(true)}
        className={`min-h-11 w-full border border-white/[0.08] bg-slate-950/60 px-4 py-6 text-center text-body text-white/60 transition-colors hover:text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 ${embedded ? "rounded-none border-x-0" : "rounded-xl"}`}
      >
        Large diff ({changedLines.toLocaleString()} changed lines) — render anyway
      </button>
    );
  }
  return (
    <DiffView
      oldValue={diff.oldText}
      newValue={diff.newText}
      fullscreen
      sideBySide={sideBySide}
      collapseContext
      lineWrap={lineWrap}
      ownership={ownership}
      bare={embedded}
    />
  );
}
