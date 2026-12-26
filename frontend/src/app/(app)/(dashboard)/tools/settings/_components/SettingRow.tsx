"use client";

import clsx from "clsx";
import { AlertTriangle } from "lucide-react";
import type { ReactNode } from "react";

/**
 * One labeled control row inside a settings section.
 *
 * - Mobile (default): label/description stacked above control, full-width
 *   control. Comfortable vertical spacing.
 * - Desktop (md+): label/description on the left, control right-aligned.
 *
 * `warning` shows an amber inline message under the description (use for
 * "this will restart bots" style affordances). For richer activation
 * messaging above a control, use `<Notice size="sm">` inside `children`.
 */
export default function SettingRow({
  label,
  description,
  warning,
  htmlFor,
  className,
  children,
}: {
  label: string;
  description?: ReactNode;
  warning?: ReactNode;
  /** If the control is a single input, pass its id here so clicking the label focuses it. */
  htmlFor?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={clsx(
        "flex flex-col gap-2 border-b border-[var(--border-default)]/60 py-4 last:border-b-0 md:flex-row md:items-start md:justify-between md:gap-6",
        className
      )}
    >
      <div className="min-w-0 md:flex-1">
        {htmlFor ? (
          <label
            htmlFor={htmlFor}
            className="block text-body font-medium text-[var(--text-primary)]"
          >
            {label}
          </label>
        ) : (
          <span className="block text-body font-medium text-[var(--text-primary)]">
            {label}
          </span>
        )}
        {description ? (
          <p className="mt-1 text-caption text-[var(--text-secondary)]">{description}</p>
        ) : null}
        {warning ? (
          <p className="mt-1.5 inline-flex items-center gap-1.5 text-caption text-amber-300/90">
            <AlertTriangle className="h-3 w-3 shrink-0" />
            <span>{warning}</span>
          </p>
        ) : null}
      </div>
      <div className="flex w-full items-center md:w-auto md:shrink-0 md:justify-end">
        {children}
      </div>
    </div>
  );
}
