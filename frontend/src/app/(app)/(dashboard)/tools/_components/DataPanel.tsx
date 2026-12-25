"use client";

import clsx from "clsx";
import type { ReactNode } from "react";
import RetryButton from "../../tasks/_components/RetryButton";
import EmptyState from "./EmptyState";
import ErrorState from "./ErrorState";
import LoadingState from "./LoadingState";

export default function DataPanel({
  title,
  description,
  action,
  children,
  loading = false,
  error,
  onRetry,
  retrying = false,
  empty = false,
  emptyTitle,
  emptyDescription,
  className,
  bodyClassName,
  headingAs = "h2",
}: {
  title: string | ReactNode;
  description?: string;
  action?: ReactNode;
  children?: ReactNode;
  loading?: boolean;
  error?: string | null;
  /** Shown as a Retry button inside the error. */
  onRetry?: () => void;
  retrying?: boolean;
  empty?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  className?: string;
  bodyClassName?: string;
  headingAs?: "h2" | "h3";
}) {
  const HeadingTag = headingAs;

  return (
    <section className={clsx("rounded-2xl border border-[var(--border-default)] bg-[var(--surface-3)] p-2.5 backdrop-blur-sm sm:rounded-3xl sm:p-4", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <HeadingTag className="text-body font-semibold leading-8 text-[var(--text-primary)]">{title}</HeadingTag>
          {description ? <p className="text-caption text-[var(--text-secondary)]">{description}</p> : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>

      <div className={clsx("mt-4", bodyClassName)}>
        {loading ? <LoadingState label={typeof title === "string" ? `Loading ${title.toLowerCase()}...` : "Loading..."} /> : null}
        {!loading && error ? <ErrorState title={typeof title === "string" ? `${title} unavailable` : "Unavailable"} message={error}
          action={onRetry ? <RetryButton onRetry={onRetry} retrying={retrying} /> : undefined} /> : null}
        {!loading && !error && empty ? (
          <EmptyState title={emptyTitle} description={emptyDescription} />
        ) : null}
        {!loading && !error && !empty ? children : null}
      </div>
    </section>
  );
}
