"use client";

import { type KeyboardEvent, type ReactNode, useRef } from "react";

export interface SegmentedItem<K extends string> {
  key: K;
  label: string;
  /** How many it holds, dimmed after the label. */
  count?: number;
  icon?: ReactNode;
  title?: string;
}

const SEGMENT = {
  sm: "min-h-6 rounded-md px-2 text-caption",
  md: "min-h-9 rounded-lg px-3 text-caption",
  lg: "min-h-11 rounded-lg px-3 text-body",
};

/**
 * A segmented input (TASK-2168): picks one value, like a radio group, on the
 * shared tab track. Use it for a setting or form field; views of a page use
 * `ViewTabs`. Arrow keys, Home and End move and select, as radios do.
 */
export function SegmentedControl<K extends string>({ label, items, value, onChange, fill = false, size = "md", disabled = false }: {
  label: string;
  items: readonly SegmentedItem<K>[];
  value: K;
  onChange: (next: K) => void;
  /** Stretch to the container width with equal segments. */
  fill?: boolean;
  /** "sm" fits a toolbar row; the hit area stays touch-sized. "lg" leads a form. */
  size?: "sm" | "md" | "lg";
  disabled?: boolean;
}) {
  const refs = useRef<Partial<Record<string, HTMLButtonElement | null>>>({});
  const pick = (index: number) => {
    const item = items[(index + items.length) % items.length];
    onChange(item.key);
    refs.current[item.key]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") pick(index + 1);
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") pick(index - 1);
    else if (event.key === "Home") pick(0);
    else if (event.key === "End") pick(items.length - 1);
    else return;
    event.preventDefault();
  };
  return (
    <div role="radiogroup" aria-label={label} aria-disabled={disabled || undefined} className={`tab-menu-track ${disabled ? "opacity-50" : ""} ${size === "sm" ? "gap-0.5 p-0.5" : "gap-1 p-1"} ${fill ? "grid w-full auto-cols-fr grid-flow-col" : "inline-flex"}`}>
      {items.map((item, index) => {
        const checked = item.key === value;
        return (
          <button
            key={item.key}
            ref={(node) => { refs.current[item.key] = node; }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            title={item.title}
            disabled={disabled}
            onClick={() => onChange(item.key)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={`touch-hit inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:pointer-events-none ${SEGMENT[size]} font-medium transition-colors focus-visible:outline-2 focus-visible:outline-cyan-300 ${
              checked ? "bg-white/[0.12] text-white shadow-sm" : "text-white/60 hover:bg-white/[0.05] hover:text-white/90"
            }`}
          >
            {item.icon}
            {item.label}
            {item.count === undefined ? null : <span className="tabular-nums opacity-70">{item.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
