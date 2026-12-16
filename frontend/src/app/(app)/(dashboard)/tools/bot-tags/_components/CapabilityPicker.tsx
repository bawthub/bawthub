import { useState, type KeyboardEvent } from "react";
import { Check, Plus, X } from "lucide-react";
import type { BotTagCapability } from "@/app/tools/api";
import { parseCapabilities, unknownCapabilities } from "./capabilities";
import { capabilityError } from "./tagPanelState";

/**
 * TASK-3235: capabilities as a tick list from the backend registry, each with
 * what it does. A selected token the registry doesn't know is flagged, since
 * no code reads it. A custom token can still be added. Typed-but-uncommitted
 * custom text is reported, so Save and the dirty guard count it.
 */
export function CapabilityPicker({ selected, pending, known, loading, disabled, onChange }: {
  selected: string[];
  pending: string;
  known: BotTagCapability[];
  loading: boolean;
  disabled: boolean;
  onChange: (selected: string[], pending: string) => void;
}) {
  const [adding, setAdding] = useState(pending !== "");
  const [error, setError] = useState<string | null>(null);
  const toggle = (slug: string) =>
    onChange(selected.includes(slug) ? selected.filter((s) => s !== slug) : [...selected, slug], pending);
  const commit = () => {
    const add = parseCapabilities(pending);
    const bad = add.map(capabilityError).find(Boolean) ?? null;
    setError(bad);
    if (bad) return;
    onChange([...new Set([...selected, ...add])], "");
    setAdding(false);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") { e.preventDefault(); commit(); }
    else if (e.key === "Escape" && pending === "") { e.stopPropagation(); setAdding(false); }
  };
  const unknown = unknownCapabilities(selected, known);
  return (
    <div className="space-y-1.5">
      {loading && known.length === 0 && (
        <div className="h-24 animate-pulse rounded-lg border border-white/10 bg-white/[0.03]" aria-label="Loading capabilities" />
      )}
      <div role="group" aria-label="Capabilities" className="space-y-1.5">
        {known.map((cap) => {
          const on = selected.includes(cap.slug);
          return (
            <label key={cap.slug}
              className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-2.5 py-2 transition ${
                on ? "border-sky-300/40 bg-sky-300/[0.08]" : "border-white/10 hover:border-white/20"
              } ${disabled ? "cursor-default opacity-60" : ""}`}>
              <input type="checkbox" className="peer sr-only" checked={on} disabled={disabled} onChange={() => toggle(cap.slug)} />
              <span aria-hidden className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded peer-focus-visible:ring-2 peer-focus-visible:ring-sky-300/70 ${
                on ? "bg-sky-300 text-slate-950" : "border border-white/30"
              }`}>{on && <Check className="h-3 w-3" strokeWidth={3} />}</span>
              <span className="min-w-0">
                <span className="block font-mono text-label text-white/90">{cap.slug}</span>
                <span className="block text-caption text-white/60">{cap.description}</span>
              </span>
            </label>
          );
        })}
        {unknown.map((cap) => (
          <div key={cap} role="status"
            className="flex items-start gap-2.5 rounded-lg border border-amber-400/40 bg-amber-400/[0.08] px-2.5 py-2">
            <span aria-hidden className="mt-0.5 text-amber-400">⚠</span>
            <span className="min-w-0 flex-1">
              <span className="block break-all font-mono text-label text-white/90">{cap}</span>
              <span className="block text-caption text-amber-200">
                {known.length
                  ? "Not a known capability, so it does nothing. Remove it or pick one above."
                  : "Custom capability."}
              </span>
            </span>
            <button type="button" disabled={disabled} aria-label={`Remove ${cap}`}
              onClick={() => onChange(selected.filter((s) => s !== cap), pending)}
              className="touch-hit rounded-full p-0.5 text-white/50 hover:bg-white/10 hover:text-white/90"><X className="h-3.5 w-3.5" /></button>
          </div>
        ))}
      </div>
      {adding ? (
        <div>
          <input autoFocus value={pending} disabled={disabled} aria-label="Add a custom capability" aria-invalid={!!error}
            placeholder="custom_capability"
            onChange={(e) => { setError(null); onChange(selected, e.target.value); }}
            onKeyDown={onKey} onBlur={() => { if (pending.trim()) commit(); else setAdding(false); }}
            className={`w-full rounded-lg border bg-white/[0.03] px-2.5 py-2 font-mono text-label text-white/90 outline-none placeholder:text-white/25 focus:border-sky-300/60 ${
              error ? "border-red-400/50" : "border-white/10"
            }`} />
          {error && <p role="alert" className="mt-1 text-caption text-red-300">{error}</p>}
        </div>
      ) : (
        <button type="button" disabled={disabled} onClick={() => setAdding(true)}
          className="flex w-full items-center gap-1.5 rounded-lg border border-dashed border-white/15 px-2.5 py-2 text-left text-caption text-white/55 hover:border-white/30 hover:text-white/80">
          <Plus className="h-3.5 w-3.5" />Add a custom capability…
        </button>
      )}
    </div>
  );
}
