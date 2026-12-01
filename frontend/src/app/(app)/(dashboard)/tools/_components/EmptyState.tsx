"use client";

import { Inbox } from "lucide-react";

export default function EmptyState({
  title = "Nothing to show",
  description,
}: {
  title?: string;
  description?: string;
}) {
  return (
    <div className="flex min-h-32 flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--surface-0)] px-4 py-6 text-center">
      <Inbox className="h-5 w-5 text-[var(--text-muted)]" aria-hidden="true" />
      <p className="mt-3 text-body font-medium text-[var(--text-secondary)]">{title}</p>
      {description ? <p className="mt-1 max-w-sm text-caption text-[var(--text-tertiary)]">{description}</p> : null}
    </div>
  );
}
