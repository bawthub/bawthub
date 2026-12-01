"use client";

interface NavBadgeProps {
  /** Value to show. Renders nothing when <= 0. Clamped to "9+" above 9. */
  count: number;
  /** Accessible label, e.g. "3 tasks in review" — used for aria-label + title. */
  label: string;
}

/**
 * Small count badge overlaid on a nav icon's top-right corner.
 *
 * Single source of styling so every nav badge (chat activity, tasks in review,
 * ...) looks identical. Based on the original Chat activity badge.
 */
export default function NavBadge({ count, label }: NavBadgeProps) {
  if (count <= 0) return null;
  return (
    <span className="pointer-events-none absolute -top-[3px] -right-[5px] z-10">
      <span
        className="nav-count-badge flex h-[14px] min-w-[14px] items-center justify-center rounded-full bg-red-600 px-[4px] text-caption font-semibold leading-none text-white tabular-nums shadow-[0_1px_2px_rgba(0,0,0,0.4)] ring-1 ring-black/25"
        aria-label={label}
        title={label}
      >
        {count > 9 ? "9+" : count}
      </span>
    </span>
  );
}
