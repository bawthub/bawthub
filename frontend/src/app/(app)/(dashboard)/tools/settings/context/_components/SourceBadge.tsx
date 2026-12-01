"use client";

import { sourceStyle } from "../_lib/contextModel";

/**
 * Provenance badge — makes "default vs override" unmistakable at a glance.
 * muted = code default · sky = global · emerald = bot override · amber = per-turn.
 */
export default function SourceBadge({ source }: { source: string | undefined }) {
  const { cls, label } = sourceStyle(source);
  return (
    <span
      className={`shrink-0 rounded border px-1.5 py-px text-caption font-medium uppercase tracking-wide ${cls}`}
    >
      {label}
    </span>
  );
}
