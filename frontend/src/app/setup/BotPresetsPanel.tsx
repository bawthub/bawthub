import type { BotPresetRow, BotPresetsState } from "./api";

interface BotPresetsPanelProps {
  state: BotPresetsState;
  selection: string[];
  onToggle: (ref: string) => void;
  disabled?: boolean;
}

/** Plain-language note for a preset that won't simply be created. */
export function presetRowNote(row: BotPresetRow | undefined): string | null {
  if (!row) return null;
  if (row.action === "skip" || row.action === "blocked" || row.action === "failed") return row.reason ?? null;
  return [row.endpoint && `Model: ${row.endpoint}.`, row.note].filter(Boolean).join(" ") || null;
}

/** Stock and imported presets, plus a prompt for saved choices that are no longer offered. */
export function BotPresetsPanel({ state, selection, onToggle, disabled }: BotPresetsPanelProps) {
  const rows = new Map(state.plan.map((row) => [row.ref, row]));
  const offered = new Set(state.packs.flatMap((pack) => pack.presets.map((preset) => preset.ref)));
  const retired = state.plan.filter((row) => !offered.has(row.ref));
  return (
    <section className="space-y-4" aria-labelledby="setup-presets-heading">
      <div className="space-y-2">
        <h3 id="setup-presets-heading" className="text-title font-semibold text-white/85">Choose your bots</h3>
        <p className="max-w-2xl text-reading leading-7 text-white/60">
          Pick any mix. Each preset needs a compatible connected model. Existing bots are left unchanged. The stock lineup does not grant special permissions.
        </p>
      </div>
      {retired.length > 0 && (
        <ul role="status" className="max-w-2xl space-y-1 rounded-lg border border-amber-300/30 bg-amber-300/[0.06] p-4 text-body leading-6 text-amber-100/85">
          {retired.map((row) => <li key={row.ref}>{row.reason}</li>)}
        </ul>
      )}
      {state.packs.map((pack) => (
        <fieldset key={pack.pack} className="space-y-3">
          <legend className="mb-2 text-body font-medium text-white/75">{pack.title}</legend>
          {pack.description && <p className="max-w-2xl text-body leading-6 text-white/50">{pack.description}</p>}
          <div className="grid gap-3 lg:grid-cols-2">
            {pack.presets.map((preset) => {
              const checked = selection.includes(preset.ref);
              const note = checked ? presetRowNote(rows.get(preset.ref)) : null;
              const id = `preset-${preset.ref.replace(/[^a-z0-9_-]/gi, "-")}`;
              return (
                <label key={preset.ref} htmlFor={id}
                  className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-4 text-body ${checked ? "border-cyan-300/40 bg-cyan-300/[0.06]" : "border-white/10 bg-white/[0.025]"}`}>
                  <input id={id} type="checkbox" checked={checked} disabled={disabled}
                    onChange={() => onToggle(preset.ref)}
                    className="mt-1 size-4 shrink-0 accent-cyan-300 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-300" />
                  <span className="min-w-0 space-y-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {preset.icon && <span aria-hidden="true">{preset.icon}</span>}
                      <span className="font-medium text-white/90">{preset.name}</span>
                      <span className="rounded-full border border-white/15 px-2 py-0.5 text-caption text-white/60">{preset.role}</span>
                      {preset.recommended && (
                        <span className="rounded-full border border-emerald-300/30 px-2 py-0.5 text-caption text-emerald-100/80">Recommended</span>
                      )}
                    </span>
                    <span className="block leading-6 text-white/65">{preset.summary}</span>
                    {preset.pick_if && <span className="block leading-6 text-white/50">Pick it if: {preset.pick_if}</span>}
                    {preset.differs && <span className="block leading-6 text-white/50">How it differs: {preset.differs}</span>}
                    {note && <span className="block leading-6 text-amber-100/80">{note}</span>}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ))}
    </section>
  );
}
