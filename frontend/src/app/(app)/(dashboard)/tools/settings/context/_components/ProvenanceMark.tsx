"use client";

/** Quiet provenance marker for the global page: a ring is the built-in default, a filled diamond is set globally. */
export function ProvenanceMark({ explicit, decorative = false }: { explicit: boolean; decorative?: boolean }) {
  const label = explicit ? "Set globally" : "Built-in default";
  return (
    <span
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": label, title: label })}
      className={`inline-block h-2 w-2 shrink-0 ${explicit ? "rotate-45 rounded-[2px] bg-cyan-300" : "rounded-full border-[1.5px] border-slate-400"}`}
    />
  );
}

export function ProvenanceLegend() {
  return (
    <div className="flex items-center gap-4 text-caption text-white/65">
      <span className="flex items-center gap-2"><ProvenanceMark explicit={false} decorative />Built-in default</span>
      <span className="flex items-center gap-2"><ProvenanceMark explicit decorative />Set globally</span>
    </div>
  );
}
