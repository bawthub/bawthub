"use client";

import clsx from "clsx";
import type { ReactNode } from "react";
import FreshnessIndicator from "./FreshnessIndicator";

export default function PageHeader({
  title,
  description,
  note,
  statusBar,
  contextChips,
  statusChips,
  primaryAction,
  secondaryAction,
  lastUpdated,
  hasError = false,
  className,
}: {
  title: string;
  /** Left out on a phone. */
  description?: string;
  /** Follows the description, and stays on a phone. */
  note?: string | null;
  /** Content rendered inline with the title row on desktop, below on mobile */
  statusBar?: ReactNode;
  contextChips?: ReactNode;
  statusChips?: ReactNode;
  primaryAction?: ReactNode;
  secondaryAction?: ReactNode;
  lastUpdated?: unknown;
  hasError?: boolean;
  className?: string;
}) {
  const hasControls = Boolean(
    contextChips ||
    statusChips ||
    lastUpdated ||
    secondaryAction ||
    primaryAction
  );

  return (
    <header
      className={clsx(
        "relative rounded-3xl border border-[var(--border-default)]",
        "bg-gradient-to-r from-slate-950/92 via-slate-900/90 to-slate-950/92 px-3 py-3 backdrop-blur-xl sm:px-5 sm:py-4",
        className
      )}
    >
      {/* Title row — stacks on mobile, side-by-side on sm+ */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-reading font-semibold text-[var(--text-primary)] sm:text-title">{title}</h1>
          {description || note ? <p className={clsx("mt-0.5 text-caption text-[var(--text-secondary)] sm:text-body sm:mt-1", !note && "hidden sm:block")}>
            {description ? <span className="hidden sm:inline">{description} </span> : null}{note}
          </p> : null}
        </div>

        {statusBar ? (
          <div className="min-w-0 overflow-x-auto scrollbar-hide sm:shrink-0">{statusBar}</div>
        ) : null}
      </div>

      {/* Controls */}
      {hasControls ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {contextChips}
          {statusChips}
          {lastUpdated ? <FreshnessIndicator lastUpdated={lastUpdated} hasError={hasError} /> : null}
          {secondaryAction}
          {primaryAction}
        </div>
      ) : null}
    </header>
  );
}
