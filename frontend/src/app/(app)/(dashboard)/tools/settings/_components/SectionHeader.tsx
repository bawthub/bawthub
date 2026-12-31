"use client";

import clsx from "clsx";
import type { ReactNode } from "react";

/**
 * Header rendered at the top of every settings section. Section switching
 * lives in the layout's horizontal tabs, so there is no back link here.
 *
 * - `rightSlot` is for section-level actions (refresh button, status pill,
 *   etc.). Stacks below the title on mobile, sits to the right on desktop.
 */
export default function SectionHeader({
  title,
  description,
  rightSlot,
  className,
}: {
  title: string;
  description?: ReactNode;
  rightSlot?: ReactNode;
  className?: string;
}) {
  return (
    <div className={clsx("mb-4 flex flex-col gap-2", className)}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <h1 className="text-title font-semibold leading-tight text-[var(--text-primary)] sm:text-subtitle">
            {title}
          </h1>
          {description ? (
            <p className="mt-1 text-body text-[var(--text-secondary)]">{description}</p>
          ) : null}
        </div>
        {rightSlot ? <div className="shrink-0">{rightSlot}</div> : null}
      </div>
    </div>
  );
}
