import { useState } from "react";
import type { BotPreset, BotPresetRow, BotPresetsState } from "./api";
import { EmojiPickerPopup } from "@/app/botForm/EmojiPickerPopup";
import { presetModelLabel, type PresetIdentity, type TeamModelOption } from "./presetLineup";
import { LOCKED_COORDINATOR_NOTE, NEW_BOT_ABILITIES, lockedCoordinator } from "./teamPlan";
import { Notice } from "@/lib/ui/Notice";

interface BotPresetsPanelProps {
  state: BotPresetsState;
  selection: string[];
  models?: readonly TeamModelOption[];
  onToggle: (ref: string) => void;
  identities?: Record<string, PresetIdentity>;
  onIdentityChange?: (ref: string, fields: PresetIdentity) => void;
  disabled?: boolean;
}

/** Name and emoji for a checked preset, edited in place (TASK-2971). */
export function PresetIdentityEditor({ preset, value, onChange, disabled }: {
  preset: BotPreset; value: PresetIdentity | undefined; onChange: (fields: PresetIdentity) => void; disabled?: boolean;
}) {
  const [picking, setPicking] = useState(false);
  const id = `preset-name-${preset.ref.replace(/[^a-z0-9_-]/gi, "-")}`;
  const icon = value?.avatar || preset.icon;
  return <div className="flex items-end gap-2 border-t border-white/10 px-4 pb-4 pt-3">
    <button type="button" disabled={disabled} onClick={() => setPicking(true)}
      aria-label={`Change ${value?.name || preset.name}'s icon`}
      className="flex size-11 shrink-0 items-center justify-center rounded-lg border border-white/20 text-title focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">
      {icon || "🙂"}
    </button>
    <label htmlFor={id} className="min-w-0 flex-1 space-y-1 text-caption text-white/60">
      <span className="block">Name</span>
      <input id={id} value={value?.name ?? preset.name} maxLength={80} disabled={disabled}
        onChange={(event) => onChange({ ...value, name: event.target.value })}
        className="min-h-11 w-full rounded-lg border border-white/15 bg-slate-950/70 px-3 text-body text-white focus-visible:outline-2 focus-visible:outline-cyan-300" />
    </label>
    {picking && <EmojiPickerPopup title={`Icon for ${value?.name || preset.name}`}
      onPick={(avatar) => onChange({ ...value, avatar })} onClose={() => setPicking(false)} />}
  </div>;
}

/** Plain-language note for a preset that won't simply be created. */
export function presetRowNote(row: BotPresetRow | undefined): string | null {
  if (!row) return null;
  // The server's wording assumes nothing is connected; by the team step a provider
  // usually is, and what's missing is a chat model (TASK-3540).
  if (row.code === "no_chat_model") return "Add a chat model.";
  if (row.action === "skip" || row.action === "blocked" || row.action === "failed") return row.reason ?? null;
  return row.note || null;
}

/** Stock and imported presets, plus a prompt for saved choices that are no longer offered. */
export function BotPresetsPanel({ state, selection, models = [], onToggle, identities, onIdentityChange, disabled }: BotPresetsPanelProps) {
  const rows = new Map(state.plan.map((row) => [row.ref, row]));
  const offered = new Set(state.packs.flatMap((pack) => pack.presets.map((preset) => preset.ref)));
  const retired = state.plan.filter((row) => !offered.has(row.ref));
  const locked = lockedCoordinator(selection, state.packs.flatMap((pack) => pack.presets), state.coordinator_required);
  return (
    <section className="space-y-4" aria-labelledby="setup-presets-heading">
      <div className="space-y-2">
        <h3 id="setup-presets-heading" className="text-title font-semibold text-white/85">Choose your bots</h3>
        <p className="max-w-2xl text-reading leading-7 text-white/60">
          Pick any mix. Every new bot can {NEW_BOT_ABILITIES} Each preset needs a compatible connected model. Existing bots are left unchanged. The stock lineup does not grant special permissions.
        </p>
      </div>
      {retired.length > 0 && (
        <Notice tone="warning" className="max-w-2xl"><ul className="space-y-1">
          {retired.map((row) => <li key={row.ref}>{row.reason}</li>)}
        </ul></Notice>
      )}
      {state.packs.map((pack) => (
        <fieldset key={pack.pack} className="space-y-3">
          <legend className="mb-2 text-body font-medium text-white/75">{pack.title}</legend>
          {pack.description && <p className="max-w-2xl text-body leading-6 text-white/50">{pack.description}</p>}
          <div className="grid gap-3 lg:grid-cols-2">
            {pack.presets.map((preset) => {
              const checked = selection.includes(preset.ref);
              const note = checked ? presetRowNote(rows.get(preset.ref)) : null;
              const model = checked ? presetModelLabel(rows.get(preset.ref), models) : null;
              const id = `preset-${preset.ref.replace(/[^a-z0-9_-]/gi, "-")}`;
              const custom = identities?.[preset.ref];
              return (
                <div key={preset.ref} className={`rounded-lg border ${checked ? "border-cyan-300/40 bg-cyan-300/[0.06]" : "border-white/10 bg-white/[0.025]"}`}>
                <label htmlFor={id}
                  className="flex min-h-11 cursor-pointer items-start gap-3 p-4 text-body">
                  <input id={id} type="checkbox" checked={checked} disabled={disabled || locked === preset.ref}
                    onChange={() => onToggle(preset.ref)}
                    className="mt-1 size-4 shrink-0 accent-cyan-300 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-300" />
                  <span className="min-w-0 space-y-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {(custom?.avatar || preset.icon) && <span aria-hidden="true">{custom?.avatar || preset.icon}</span>}
                      <span className="font-medium text-white/90">{custom?.name?.trim() || preset.name}</span>
                      <span className="rounded-full border border-white/15 px-2 py-0.5 text-caption text-white/60">{preset.role}</span>
                      {preset.recommended && (
                        <span className="rounded-full border border-emerald-300/30 px-2 py-0.5 text-caption text-emerald-100/80">Recommended</span>
                      )}
                    </span>
                    <span className="block leading-6 text-white/65">{preset.summary}</span>
                    {preset.pick_if && <span className="block leading-6 text-white/50">Pick it if: {preset.pick_if}</span>}
                    {preset.differs && <span className="block leading-6 text-white/50">How it differs: {preset.differs}</span>}
                    {locked === preset.ref && <span className="block leading-6 text-white/50">{LOCKED_COORDINATOR_NOTE}</span>}
                    {model && <span className="block leading-6 text-white/60">Model: {model}</span>}
                    {note && <span className="block leading-6 text-amber-100/80">{note}</span>}
                  </span>
                </label>
                {checked && onIdentityChange && <PresetIdentityEditor preset={preset} value={custom} disabled={disabled}
                  onChange={(fields) => onIdentityChange(preset.ref, fields)} />}
                </div>
              );
            })}
          </div>
        </fieldset>
      ))}
    </section>
  );
}
