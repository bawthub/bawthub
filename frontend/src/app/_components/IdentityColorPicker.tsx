"use client";

import { Check, ChevronDown, Loader2, Palette, Save } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import {
  avatarStyle,
  bubbleStyle,
  derivePalette,
  getBubbleShapeClass,
  type BotColorRecord,
} from "@/lib/botColorUtils";
import { useIdentityColorOptions } from "@/lib/useIdentityColors";
import HsvColorField from "./HsvColorField";
import { useExclusivePicker } from "./useExclusivePicker";

interface IdentityColorPickerProps {
  value: string | null | undefined;
  onSave: (color: string) => void | Promise<void>;
  disabled?: boolean;
  saving?: boolean;
  label?: string;
  previewLabel?: string;
  className?: string;
  collapsible?: boolean;
  /** Hide the visible legend when the host surface already titles the picker. */
  hideLegend?: boolean;
}

function optionForValue(options: BotColorRecord[], value: string | null | undefined) {
  const normalized = value?.trim().toLowerCase();
  return normalized ? options.find((option) => option.richName.toLowerCase() === normalized) : undefined;
}

function initialHex(options: BotColorRecord[], value: string | null | undefined): string {
  if (value && /^#[0-9a-f]{6}$/i.test(value.trim())) return value.trim().toLowerCase();
  return optionForValue(options, value)?.hex.toLowerCase() || "#64748b";
}

export default function IdentityColorPicker({
  value,
  onSave,
  disabled = false,
  saving = false,
  label = "Identity color",
  previewLabel = "You",
  className = "",
  collapsible = false,
  hideLegend = false,
}: IdentityColorPickerProps) {
  const [expanded, setExpanded] = useState(!collapsible);
  const rootRef = useRef<HTMLFieldSetElement>(null);
  // Only the collapsible form acts as a popover; the inline form stays open.
  useExclusivePicker(collapsible && expanded, setExpanded, [rootRef]);
  const options = useIdentityColorOptions();
  const sourceKey = `${value ?? ""}\u0000${options.map((option) => `${option.richName}:${option.hex}`).join("|")}`;
  const [draft, setDraft] = useState(() => ({
    sourceKey,
    pickerHex: initialHex(options, value),
    selectedPreset: optionForValue(options, value)?.richName ?? null as string | null,
  }));
  if (draft.sourceKey !== sourceKey) {
    setDraft({
      sourceKey,
      pickerHex: initialHex(options, value),
      selectedPreset: optionForValue(options, value)?.richName ?? null,
    });
  }
  const { pickerHex, selectedPreset } = draft;

  const validHex = /^#[0-9a-f]{6}$/i.test(pickerHex);
  const preview = useMemo(() => validHex ? derivePalette(pickerHex) : null, [pickerHex, validHex]);
  const targetValue = selectedPreset || (validHex ? pickerHex.toLowerCase() : "");
  const unchanged = targetValue.toLowerCase() === (value?.trim().toLowerCase() || "");
  const initials = previewLabel.trim().split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "?";

  const updateHex = (hex: string) => {
    setDraft({ sourceKey, pickerHex: hex, selectedPreset: null });
  };

  return (
    <fieldset ref={rootRef} className={`min-w-0 ${className}`} disabled={disabled || saving}>
      <legend className={collapsible || hideLegend ? "sr-only" : "mb-2 text-caption font-semibold uppercase tracking-[0.14em] text-white/55"}>
        {label}
      </legend>

      {collapsible && (
        <button
          type="button"
          onClick={() => setExpanded((open) => !open)}
          className="flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.025] px-3 text-left hover:border-white/20 hover:bg-white/[0.06] focus:outline-none focus:ring-2 focus:ring-cyan-300/60"
          aria-expanded={expanded}
        >
          <Palette className="h-4 w-4 shrink-0 text-white/70" />
          <span className="min-w-0 flex-1 text-body font-medium text-white/80">{label}</span>
          <span className="h-5 w-5 shrink-0 rounded-full border border-white/20" style={{ backgroundColor: preview?.hex || "#64748b" }} aria-hidden="true" />
          <ChevronDown className={`h-4 w-4 shrink-0 text-white/45 transition-transform ${expanded ? "rotate-180" : ""}`} />
        </button>
      )}

      {expanded && <div className={`rounded-2xl border border-white/10 bg-white/[0.025] p-3 sm:p-4 ${collapsible ? "mt-2" : ""}`}>
        <div className="flex items-center gap-2.5">
          <Palette className="h-4 w-4 shrink-0 text-white/70" />
          <span className="text-body font-medium text-white/80">Custom color</span>
          {selectedPreset && <span className="ml-auto truncate font-mono text-caption text-white/38">{selectedPreset}</span>}
        </div>

        <HsvColorField value={pickerHex} onChange={updateHex} className="mt-3" />

        <div className="mt-3 grid grid-cols-[44px_minmax(0,1fr)_44px] gap-2">
          <span
            className="h-11 w-11 rounded-xl border border-white/15 shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]"
            style={{ backgroundColor: validHex ? pickerHex : "#64748b" }}
            aria-hidden="true"
          />
          <label className="min-w-0">
            <span className="sr-only">Hex color</span>
            <input
              type="text"
              value={pickerHex}
              onChange={(event) => updateHex(event.target.value)}
              placeholder="#64748b"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className={`h-11 w-full rounded-xl border bg-slate-950/45 px-3 font-mono text-reading text-white placeholder:text-white/25 focus:outline-none focus:ring-2 ${validHex ? "border-white/12 focus:border-cyan-300/45 focus:ring-cyan-300/25" : "border-red-400/45 focus:border-red-300/60 focus:ring-red-300/25"}`}
              aria-invalid={!validHex}
            />
          </label>
          <button
            type="button"
            onClick={() => void onSave(targetValue)}
            disabled={!validHex || unchanged || saving}
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-emerald-300/25 bg-emerald-400/15 text-emerald-200 transition-colors hover:bg-emerald-400/24 focus:outline-none focus:ring-2 focus:ring-emerald-300/60 disabled:cursor-not-allowed disabled:opacity-35"
            aria-label="Save identity color"
            title="Save color"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          </button>
        </div>

        {preview && (
          <div className="mt-3 flex min-w-0 items-center gap-3 rounded-xl border border-white/8 bg-slate-950/35 p-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-caption font-bold text-white" style={avatarStyle(preview)}>
              {initials}
            </div>
            <div className={`min-w-0 px-3 py-2 text-body font-medium text-white ${getBubbleShapeClass(false)}`} style={bubbleStyle(preview, false)}>
              Color preview
            </div>
          </div>
        )}

        <div className="mt-4">
          <p className="mb-2 text-caption font-medium text-white/45">Presets</p>
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-6" role="radiogroup" aria-label={`${label} presets`}>
            {options.map((option) => {
              const selected = selectedPreset?.toLowerCase() === option.richName.toLowerCase();
              return (
                <button
                  key={option.richName}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={option.label}
                  title={option.label}
                  onClick={() => {
                    setDraft({
                      sourceKey,
                      pickerHex: option.hex.toLowerCase(),
                      selectedPreset: option.richName,
                    });
                  }}
                  className={`relative flex min-h-11 items-center justify-center rounded-xl border transition-[border-color,background-color,transform] duration-150 focus:outline-none focus:ring-2 focus:ring-cyan-300/60 active:scale-95 ${selected ? "border-white/45 bg-white/[0.12]" : "border-white/10 bg-white/[0.025] hover:border-white/25 hover:bg-white/[0.07]"}`}
                >
                  <span className="h-7 w-7 rounded-full border border-white/25 shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_4px_10px_rgba(0,0,0,0.25)]" style={{ backgroundColor: option.hex }} aria-hidden="true" />
                  {selected && <Check className="absolute right-1 top-1 h-3.5 w-3.5 text-white" />}
                </button>
              );
            })}
          </div>
        </div>
      </div>}
    </fieldset>
  );
}
