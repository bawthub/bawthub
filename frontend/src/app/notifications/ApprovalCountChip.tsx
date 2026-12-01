"use client";

import { ShieldAlert } from "lucide-react";

/**
 * Solid amber ShieldAlert + count (TASK-1363). Distinct from the unread
 * notification badge so "7 unread + 1 approval" reads as both. Decorative: the
 * owning control carries the count in its accessible name.
 */
export default function ApprovalCountChip({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span
      className="inline-flex h-[18px] items-center gap-0.5 rounded-md bg-amber-400 px-1 text-caption font-bold tabular-nums leading-none text-slate-950"
      aria-hidden="true"
    >
      <ShieldAlert className="h-3 w-3" strokeWidth={2.5} />
      {count > 9 ? "9+" : count}
    </span>
  );
}
