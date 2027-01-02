"use client";

import clsx from "clsx";
import { type ReactNode, useCallback, useId, useRef } from "react";

/* ── Types ────────────────────────────────────── */

export interface RadioOption<T extends string = string> {
  value: T;
  label: string;
  /** Optional secondary line rendered under the label. */
  description?: ReactNode;
  disabled?: boolean;
  /** Cards only: a decorative emoji or picture before the label. */
  icon?: ReactNode;
  /** Cards only: set on its own row, away from the others. */
  apart?: boolean;
}

export interface RadioGroupProps<T extends string = string> {
  /** Null while nothing is chosen. */
  value: T | null;
  onChange: (value: T) => void;
  options: RadioOption<T>[];
  /** Accessible name for the group (screen readers). */
  label?: string;
  disabled?: boolean;
  size?: "sm" | "md";
  /** Row layout (vertical, default) or side-by-side segments (horizontal). */
  orientation?: "vertical" | "horizontal";
  /** Two-column cards without a dot, for a choice that fills a setup step. */
  cards?: boolean;
  /** Vertical rows each in their own outline, for a page's main choice. */
  boxed?: boolean;
  className?: string;
}

/* ── Size tokens ──────────────────────────────── */

const SIZE = {
  sm: {
    row: "gap-2 px-2 py-1.5",
    dot: "h-3.5 w-3.5",
    dotInner: "h-1.5 w-1.5",
    label: "text-caption",
    desc: "text-caption",
  },
  md: {
    row: "gap-2.5 px-2.5 py-2",
    dot: "h-4 w-4",
    dotInner: "h-2 w-2",
    label: "text-body",
    desc: "text-caption",
  },
} as const;

/* ── Component ────────────────────────────────── */

export function RadioGroup<T extends string = string>({
  value,
  onChange,
  options,
  label,
  disabled = false,
  size = "sm",
  orientation = "vertical",
  cards = false,
  boxed = false,
  className,
}: RadioGroupProps<T>) {
  const horizontal = orientation === "horizontal";
  const groupId = useId();
  const s = SIZE[size];
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const selectableIndexes = options
    .map((o, i) => (o.disabled ? -1 : i))
    .filter((i) => i >= 0);

  const focusAndSelect = useCallback(
    (idx: number) => {
      const opt = options[idx];
      if (!opt || opt.disabled) return;
      onChange(opt.value);
      rowRefs.current[idx]?.focus();
    },
    [options, onChange],
  );

  const move = useCallback(
    (currentIdx: number, dir: 1 | -1) => {
      if (selectableIndexes.length === 0) return;
      const pos = selectableIndexes.indexOf(currentIdx);
      const nextPos =
        pos < 0
          ? 0
          : (pos + dir + selectableIndexes.length) % selectableIndexes.length;
      focusAndSelect(selectableIndexes[nextPos]);
    },
    [selectableIndexes, focusAndSelect],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent, idx: number) => {
      if (disabled) return;
      switch (e.key) {
        case "ArrowDown":
        case "ArrowRight":
          e.preventDefault();
          move(idx, 1);
          break;
        case "ArrowUp":
        case "ArrowLeft":
          e.preventDefault();
          move(idx, -1);
          break;
        case "Home":
          e.preventDefault();
          if (selectableIndexes.length) focusAndSelect(selectableIndexes[0]);
          break;
        case "End":
          e.preventDefault();
          if (selectableIndexes.length)
            focusAndSelect(selectableIndexes[selectableIndexes.length - 1]);
          break;
        case " ":
        case "Enter":
          e.preventDefault();
          focusAndSelect(idx);
          break;
      }
    },
    [disabled, move, focusAndSelect, selectableIndexes],
  );

  const selectedIdx = options.findIndex((o) => o.value === value);
  // Roving tabindex: the checked row is the single tab stop; if nothing is
  // checked, the first selectable row takes the stop so the group is reachable.
  const tabStopIdx = selectedIdx >= 0 ? selectedIdx : (selectableIndexes[0] ?? -1);

  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      className={clsx(
        cards ? "grid gap-2 sm:grid-cols-2" : ["flex", boxed ? "gap-2.5" : "gap-1", horizontal ? "flex-row flex-wrap" : "flex-col"],
        className,
      )}
    >
      {options.map((opt, i) => {
        const isSelected = opt.value === value;
        const isDisabled = disabled || opt.disabled;
        return (
          <button
            key={opt.value}
            ref={(el) => { rowRefs.current[i] = el; }}
            type="button"
            role="radio"
            id={`${groupId}-radio-${i}`}
            aria-checked={isSelected}
            aria-disabled={isDisabled || undefined}
            tabIndex={i === tabStopIdx ? 0 : -1}
            disabled={isDisabled}
            onClick={() => { if (!isDisabled) focusAndSelect(i); }}
            onKeyDown={(e) => handleKeyDown(e, i)}
            className={cards ? clsx(
              "min-h-11 rounded-lg border px-4 py-3 text-left text-body focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-50",
              opt.apart && "mt-1 sm:col-start-1 sm:justify-self-start",
              isSelected ? "border-cyan-300/40 bg-cyan-300/10 text-white" : "border-white/15 bg-white/[0.025] text-white/75",
            ) : clsx(
              "flex text-left transition-colors",
              horizontal ? "min-h-11 min-w-0 flex-1 basis-44 items-center" : "w-full items-start",
              "rounded-[var(--radius-md)] border",
              "focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
              boxed ? "gap-2.5 p-3" : s.row,
              isSelected
                ? "border-cyan-300/25 bg-cyan-400/10"
                : [horizontal || boxed ? "border-white/15" : "border-transparent", "hover:bg-white/[0.05]"],
              isDisabled && "cursor-not-allowed opacity-40",
            )}
          >
            {cards ? (
              <>
                <span className="flex items-center gap-2 font-medium">{opt.icon && <span aria-hidden="true">{opt.icon}</span>}{opt.label}</span>
                {opt.description && <span className="mt-1 block text-caption leading-5 text-white/55">{opt.description}</span>}
              </>
            ) : (<>
            <span
              aria-hidden="true"
              className={clsx(
                "mt-[1px] flex shrink-0 items-center justify-center rounded-full border transition-colors",
                s.dot,
                isSelected
                  ? "border-cyan-300 bg-cyan-400/20"
                  : "border-white/30 bg-transparent",
              )}
            >
              {isSelected && (
                <span className={clsx("rounded-full bg-cyan-300", s.dotInner)} />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={clsx(
                  "block leading-tight",
                  s.label,
                  boxed && "font-semibold",
                  isSelected ? "text-white" : "text-white/80",
                )}
              >
                {opt.label}
              </span>
              {opt.description && (
                <span className={clsx("block leading-snug", boxed ? "mt-1 text-[var(--text-secondary)]" : "mt-0.5 text-white/40", s.desc)}>
                  {opt.description}
                </span>
              )}
            </span>
            </>)}
          </button>
        );
      })}
    </div>
  );
}
