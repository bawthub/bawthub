"use client";

import { useId } from "react";

/**
 * Inline clone consent (TASK-1797). Required before a Pocket clone is
 * registered, never pre-checked; the caller resets it per voice. Previewing
 * doesn't need it: a preview clones in memory and stores nothing.
 */
export function PocketConsent({ checked, onChange, source }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Where the reference recording comes from, shown in the statement. */
  source: string;
}) {
  const id = useId();
  return (
    <label htmlFor={id} className="flex items-start gap-2 text-caption leading-snug text-white/70">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-violet-400"
      />
      <span>
        I have permission to clone and use this voice ({source}).
      </span>
    </label>
  );
}
