import type { ReactNode } from "react";

/**
 * Appearance section panel, matching the redone admin surfaces (Navigation
 * editor): faint sky wireframe, a soft top sheen instead of a frosted fill,
 * a header band, and a soft shadow.
 */
export default function AppearancePanel({ title, description, aside, children }: {
  title: string;
  description?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 overflow-hidden rounded-2xl border border-sky-200/[0.12] bg-[radial-gradient(circle_at_top,rgba(56,189,248,0.07),transparent_42%)] shadow-[0_6px_18px_rgba(2,6,23,0.18)]">
      <div className="flex flex-col gap-2 border-b border-white/[0.08] bg-[var(--surface-1)] px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4 sm:px-5">
        <div className="min-w-0">
          <h2 className="text-reading font-semibold text-[var(--text-primary)]">{title}</h2>
          {description ? <p className="mt-1 text-caption leading-relaxed text-[var(--text-secondary)]">{description}</p> : null}
        </div>
        {aside}
      </div>
      {/* Size container: lists inside lay out by the panel's width, not the page's. */}
      <div className="@container p-4 sm:p-5">{children}</div>
    </section>
  );
}

/** Inset row inside a panel (checkbox rows, list items). */
export const APPEARANCE_ROW = "rounded-xl border border-sky-200/[0.1] bg-black/15";
