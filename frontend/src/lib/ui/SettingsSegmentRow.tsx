import type { ComponentType } from "react";

export interface SegmentOption<V extends string | number = string> {
  value: V;
  label: string;
  title?: string;
}

export interface SettingsSegmentRowProps<V extends string | number = string> {
  icon: ComponentType<{ className?: string }>;
  label: string;
  options: ReadonlyArray<SegmentOption<V>>;
  value: V;
  onChange: (value: V) => void;
  disabled?: boolean;
}

/**
 * One row of a composer settings menu: icon + label on the left, a segmented
 * picker on the right. Shared by the chat menu and the Studio settings popup
 * so every settings menu in the app reads the same. Long option lists wrap
 * right-aligned instead of overflowing the 20rem popover.
 */
export function SettingsSegmentRow<V extends string | number = string>({
  icon: Icon,
  label,
  options,
  value,
  onChange,
  disabled,
}: SettingsSegmentRowProps<V>) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex min-h-9 items-center gap-2 border-t border-white/5 px-3 py-1 first:border-t-0"
    >
      <Icon className="h-3.5 w-3.5 flex-shrink-0 text-white/75" />
      <span className="whitespace-nowrap text-caption text-white/80">{label}</span>
      <div className="ml-auto inline-flex flex-wrap items-center justify-end gap-0.5 rounded-md border border-white/10 bg-white/[0.04] p-0.5">
        {options.map((opt) => (
          <button
            key={String(opt.value)}
            type="button"
            onClick={() => onChange(opt.value)}
            disabled={disabled}
            title={opt.title}
            aria-pressed={value === opt.value}
            className={`min-w-7 whitespace-nowrap rounded px-1.5 py-0.5 text-caption font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              value === opt.value
                ? "bg-cyan-400/20 text-cyan-200"
                : "text-white/55 hover:text-white/90"
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  );
}
