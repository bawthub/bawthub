"use client";

import { Ban, Cpu, Monitor, RectangleHorizontal, Timer } from "lucide-react";
import { SettingsSegmentRow, type SegmentOption } from "@/lib/ui";

export type Mode = "image" | "video";

export interface PromptBarOption {
  value: string;
  label: string;
  desc?: string;
}

export const ASPECTS: Record<Mode, PromptBarOption[]> = {
  image: [
    { value: "1:1", label: "1:1", desc: "Square" },
    { value: "2:3", label: "2:3", desc: "Tall" },
    { value: "3:2", label: "3:2", desc: "Wide" },
    { value: "9:16", label: "9:16", desc: "Vertical" },
    { value: "16:9", label: "16:9", desc: "Widescreen" },
    { value: "4:3", label: "4:3", desc: "Standard" },
    { value: "3:4", label: "3:4", desc: "Portrait" },
  ],
  video: [
    { value: "16:9", label: "16:9", desc: "Widescreen" },
    { value: "9:16", label: "9:16", desc: "Vertical" },
    { value: "1:1", label: "1:1", desc: "Square" },
    { value: "4:3", label: "4:3", desc: "Standard" },
    { value: "3:4", label: "3:4", desc: "Portrait" },
  ],
};

export const RESOLUTIONS: Record<Mode, PromptBarOption[]> = {
  image: [
    { value: "1k", label: "1K" },
    { value: "2k", label: "2K" },
  ],
  video: [
    { value: "480p", label: "480p" },
    { value: "720p", label: "720p" },
  ],
};

export const DURATIONS: PromptBarOption[] = [
  { value: "3", label: "3s" },
  { value: "5", label: "5s" },
  { value: "8", label: "8s" },
  { value: "10", label: "10s" },
  { value: "15", label: "15s" },
];

/** Aspect descriptions ("Square", "Tall") become the hover title. */
const toSegment = (o: PromptBarOption): SegmentOption => ({ value: o.value, label: o.label, title: o.desc });

const labelOf = (options: PromptBarOption[], value: string) =>
  options.find((o) => o.value === value)?.label ?? value;

export interface PromptSettingsValues {
  mode: Mode;
  provider: string;
  providerOptions: PromptBarOption[];
  onProviderChange: (provider: string) => void;
  resolution: string;
  resolutionOptions: PromptBarOption[];
  onResolutionChange: (resolution: string) => void;
  duration: number;
  durationOptions: PromptBarOption[];
  onDurationChange: (duration: number) => void;
  aspectRatio: string;
  aspectOptions: PromptBarOption[];
  onAspectRatioChange: (ratio: string) => void;
  negativePrompt: string;
  onNegativePromptChange?: (text: string) => void;
  disabled?: boolean;
}

/** One-line recap of the active settings, e.g. "Grok · 720p · 5s · 16:9" (mode is in the sub-nav). */
export function settingsSummary(s: PromptSettingsValues): string {
  const parts = [
    s.providerOptions.length > 0 ? labelOf(s.providerOptions, s.provider) : null,
    labelOf(s.resolutionOptions, s.resolution),
    s.mode === "video" ? labelOf(s.durationOptions, String(s.duration)) : null,
    labelOf(s.aspectOptions, s.aspectRatio),
  ];
  return parts.filter(Boolean).join(" · ");
}

/** Popup body for the Studio composer's settings button — chat-menu rows. */
export default function PromptSettings(s: PromptSettingsValues) {
  return (
    <div>
      {s.providerOptions.length > 0 && (
        <SettingsSegmentRow icon={Cpu} label="Model" options={s.providerOptions.map(toSegment)} value={s.provider} onChange={s.onProviderChange} disabled={s.disabled} />
      )}
      <SettingsSegmentRow icon={Monitor} label="Resolution" options={s.resolutionOptions.map(toSegment)} value={s.resolution} onChange={s.onResolutionChange} disabled={s.disabled} />
      {s.mode === "video" && (
        <SettingsSegmentRow
          icon={Timer}
          label="Duration"
          options={s.durationOptions.map(toSegment)}
          value={String(s.duration)}
          onChange={(v) => s.onDurationChange(Number(v))}
          disabled={s.disabled}
        />
      )}
      <SettingsSegmentRow icon={RectangleHorizontal} label="Aspect" options={s.aspectOptions.map(toSegment)} value={s.aspectRatio} onChange={s.onAspectRatioChange} disabled={s.disabled} />
      {s.onNegativePromptChange && (
        <label className="flex min-h-9 items-center gap-2 border-t border-white/5 px-3 py-1.5">
          <Ban className="h-3.5 w-3.5 flex-shrink-0 text-white/75" />
          <span className="whitespace-nowrap text-caption text-white/80">Avoid</span>
          <input
            type="text"
            value={s.negativePrompt}
            onChange={(e) => s.onNegativePromptChange?.(e.target.value)}
            maxLength={2000}
            disabled={s.disabled}
            placeholder="text, watermarks, extra people"
            aria-label="Things to avoid (negative prompt)"
            className="ml-auto min-h-7 min-w-0 flex-1 rounded-md border border-white/10 bg-white/[0.04] px-2 text-reading text-white/85 outline-none placeholder:text-white/30 focus:border-white/25 disabled:opacity-50 sm:text-caption"
          />
        </label>
      )}
    </div>
  );
}
