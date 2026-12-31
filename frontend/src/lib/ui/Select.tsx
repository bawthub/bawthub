"use client";

import clsx from "clsx";
import { Check, ChevronDown } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useOverlayEscape } from "./useOverlayEscape";
import { readVisibleViewport } from "./visibleViewport";

/* ── Types ────────────────────────────────────── */

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  /** Optional second line shown in full (wrapping) in the open menu, for
   *  identities a truncated label can't tell apart. Not shown in the trigger. */
  description?: string;
  icon?: ReactNode;
  /** Show the whole label in the open menu, on more lines if it needs them:
   *  touch has no hover to read a cut one. */
  wrap?: boolean;
  disabled?: boolean;
  /** The heading this option sits under in the open menu. List a group's
   *  options together; options without one get no heading. */
  group?: string;
}

export interface SelectProps<T extends string = string> {
  value: T;
  onChange: (value: T) => void;
  options: SelectOption<T>[];
  placeholder?: string;
  disabled?: boolean;
  error?: boolean;
  size?: "sm" | "md";
  className?: string;
  /** Classes for the trigger button. With `renderTrigger` they style the
   *  bare button around the custom content (hit area, focus ring). */
  triggerClassName?: string;
  /** Custom trigger renderer — replaces the default button chrome entirely.
   *  Receives open state so the caller can style accordingly. */
  renderTrigger?: (props: {
    open: boolean;
    selectedOption: SelectOption<T> | undefined;
    disabled: boolean;
  }) => ReactNode;
  portal?: boolean;
  align?: "start" | "end";
  /** Let the open menu grow wider than a compact trigger (still clamped to
   *  the viewport). */
  menuMinWidth?: number;
  /** The trigger's accessible name; a combobox doesn't take one from its text. */
  ariaLabel?: string;
  /** For long lists: a search box in the menu, with this as its placeholder.
   *  It matches label and description. */
  searchPlaceholder?: string;
  /** A second action per option (e.g. a voice preview), beside the option
   *  rather than inside it. `render` is the pointer control (keep it out of
   *  the tab order and stop its own click); keyboard users run `run` on the
   *  highlighted option with Right arrow, announced via `label`. */
  optionAction?: {
    render: (option: SelectOption<T>) => ReactNode;
    run: (option: SelectOption<T>) => void;
    label: string;
  };
}

/* ── Size tokens ──────────────────────────────── */

const SIZE = {
  sm: {
    trigger: "px-2 py-1 text-caption",
    option: "px-2 py-1.5 text-caption",
    chevron: "h-3 w-3",
    check: "h-3 w-3",
    gap: 4,
  },
  md: {
    trigger: "px-3 py-2 text-body",
    option: "px-2.5 py-2 text-body",
    chevron: "h-3.5 w-3.5",
    check: "h-3.5 w-3.5",
    gap: 6,
  },
} as const;

/* ── Dropdown panel background ────────────────── */

const PANEL_BG =
  "linear-gradient(135deg, rgba(88,28,135,0.08) 0%, rgba(15,23,42,0.97) 40%, rgba(6,182,212,0.06) 100%)";

const PANEL_SHADOW =
  "inset 0 1px 0 rgba(255,255,255,0.06), inset 0 0 0 1px rgba(15,23,42,0.64), 0 12px 28px rgba(2,6,23,0.52)";

/** Puts each run of rows that share a group under its heading, which stays in
 *  view while its rows scroll. `rows[i]` belongs to `options[i]`. */
function underHeadings(options: readonly SelectOption[], rows: ReactNode[], headingClass: string): ReactNode[] {
  const out: ReactNode[] = [];
  for (let start = 0; start < rows.length;) {
    const { group } = options[start];
    if (!group) { out.push(rows[start++]); continue; }
    let end = start + 1;
    while (end < rows.length && options[end].group === group) end++;
    out.push(
      <div key={`group:${group}`} role="group" aria-label={group} className="[&_[role=option]]:scroll-mt-9">
        {/* -top-1 covers the list's own padding, so no row shows above it. */}
        <div aria-hidden="true" className={clsx("sticky -top-1 z-10 cursor-default select-none bg-slate-900 font-semibold !text-label text-white/65", headingClass)}
          onMouseDown={(e) => e.preventDefault()}>
          {group}
        </div>
        {rows.slice(start, end)}
      </div>,
    );
    start = end;
  }
  return out;
}

/* ── Component ────────────────────────────────── */

export function Select<T extends string = string>({
  value,
  onChange,
  options: allOptions,
  placeholder = "Select…",
  disabled = false,
  error = false,
  size = "md",
  className,
  triggerClassName,
  renderTrigger,
  portal = true,
  align = "start",
  menuMinWidth,
  ariaLabel,
  searchPlaceholder,
  optionAction,
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const [flipped, setFlipped] = useState(false);
  const listboxId = useId();

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<(HTMLDivElement | null)[]>([]);

  const s = SIZE[size];

  const selectedOption = useMemo(
    () => allOptions.find((o) => o.value === value),
    [allOptions, value],
  );
  /** What the open menu lists: every option, or those matching the search. */
  const options = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? allOptions.filter((o) => `${o.label}\n${o.description ?? ""}`.toLowerCase().includes(q)) : allOptions;
  }, [allOptions, query]);

  /* ── Position ─────────────────────────────── */

  const [pos, setPos] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) {
      setPos(null);
      return false;
    }

    const rect = triggerRef.current.getBoundingClientRect();
    const gap = s.gap;
    const edgeInset = 8;

    // Use visualViewport when available (respects mobile keyboard / pinch zoom)
    const vp = window.visualViewport;
    const visible = readVisibleViewport();
    const vpHeight = visible ? visible.height : window.innerHeight;
    const vpWidth = vp ? vp.width : window.innerWidth;
    const vpOffsetTop = visible ? visible.offsetTop : 0;

    const maxPanelWidth = Math.max(140, vpWidth - edgeInset * 2);
    const panelWidth = Math.min(Math.max(rect.width, 140, menuMinWidth ?? 0), maxPanelWidth);

    const clamp = (value: number, min: number, max: number) =>
      Math.min(Math.max(value, min), Math.max(min, max));

    const idealLeft = align === "end" ? rect.right - panelWidth : rect.left;
    const left = clamp(idealLeft, edgeInset, vpWidth - panelWidth - edgeInset);

    // Flip based on available space in visual viewport
    const spaceBelow = vpHeight + vpOffsetTop - rect.bottom - gap;
    const spaceAbove = rect.top - vpOffsetTop - gap;
    const panelMaxH = Math.min(360, vpHeight * 0.6);
    const shouldFlip = spaceBelow < panelMaxH && spaceAbove > spaceBelow;
    setFlipped(shouldFlip);

    // With little room on either side (a phone keyboard is up), keep a usable
    // height and slide over the trigger instead of running under the keyboard.
    const usableHeight = Math.min(120, vpHeight - edgeInset * 2);
    const maxHeight = Math.max(usableHeight, Math.min(panelMaxH, (shouldFlip ? spaceAbove : spaceBelow) - edgeInset));
    const visibleTop = vpOffsetTop + edgeInset;
    const visibleBottom = vpOffsetTop + vpHeight - edgeInset;
    // `top` is the edge nearest the trigger: the panel's bottom when flipped.
    const top = shouldFlip
      ? clamp(rect.top - gap, visibleTop + maxHeight, visibleBottom)
      : clamp(rect.bottom + gap, visibleTop, visibleBottom - maxHeight);

    setPos({ top, left, width: panelWidth, maxHeight });
    return true;
  }, [align, menuMinWidth, s.gap]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    // Track visual viewport changes (mobile keyboard open/close, pinch zoom)
    const vp = window.visualViewport;
    if (vp) {
      vp.addEventListener("resize", updatePosition);
      vp.addEventListener("scroll", updatePosition);
    }
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      if (vp) {
        vp.removeEventListener("resize", updatePosition);
        vp.removeEventListener("scroll", updatePosition);
      }
    };
  }, [open, updatePosition]);

  /* ── Open / close ─────────────────────────── */

  const openDropdown = useCallback(() => {
    if (disabled) return;

    // Compute position before first render to avoid opening from 0,0
    updatePosition();
    setOpen(true);

    // Highlight current selection
    const idx = options.findIndex((o) => o.value === value);
    setHighlightIndex(idx >= 0 ? idx : 0);
  }, [disabled, options, updatePosition, value]);

  const closeDropdown = useCallback(() => {
    setOpen(false);
    setQuery("");
    setHighlightIndex(-1);
    setPos(null);
  }, []);

  // Only while open: a closed Select lets Escape reach the dialog around it (TASK-1407).
  useOverlayEscape(open, () => {
    closeDropdown();
    triggerRef.current?.focus();
  }, { within: triggerRef });

  const selectOption = useCallback(
    (opt: SelectOption<T>) => {
      if (opt.disabled) return;
      onChange(opt.value);
      closeDropdown();
      triggerRef.current?.focus();
    },
    [onChange, closeDropdown],
  );

  /* ── Click outside ────────────────────────── */

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current?.contains(target) ||
        panelRef.current?.contains(target)
      )
        return;
      closeDropdown();
    };
    document.addEventListener("mousedown", handler);
    document.addEventListener("touchstart", handler);
    return () => {
      document.removeEventListener("mousedown", handler);
      document.removeEventListener("touchstart", handler);
    };
  }, [open, closeDropdown]);

  /* ── Keyboard ─────────────────────────────── */

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (disabled) return;
      // In the search box every other key edits the text.
      if ((e.target as Element).tagName === "INPUT" && !["ArrowDown", "ArrowUp", "Enter"].includes(e.key)) return;

      switch (e.key) {
        case "ArrowDown":
          e.preventDefault();
          if (!open) {
            openDropdown();
          } else {
            setHighlightIndex((prev) => {
              let next = prev + 1;
              while (next < options.length && options[next].disabled) next++;
              return next < options.length ? next : prev;
            });
          }
          break;

        case "ArrowUp":
          e.preventDefault();
          if (!open) {
            openDropdown();
          } else {
            setHighlightIndex((prev) => {
              let next = prev - 1;
              while (next >= 0 && options[next].disabled) next--;
              return next >= 0 ? next : prev;
            });
          }
          break;

        case "Enter":
        case " ":
          e.preventDefault();
          if (!open) {
            openDropdown();
          } else if (highlightIndex >= 0 && highlightIndex < options.length) {
            selectOption(options[highlightIndex]);
          }
          break;

        case "ArrowRight": {
          const opt = open ? options[highlightIndex] : undefined;
          // Only options that show the action offer it (and announce it).
          if (optionAction && opt && !opt.disabled && optionAction.render(opt) != null) {
            e.preventDefault();
            optionAction.run(opt);
          }
          break;
        }

        case "Home":
          if (open) {
            e.preventDefault();
            const first = options.findIndex((o) => !o.disabled);
            if (first >= 0) setHighlightIndex(first);
          }
          break;

        case "End":
          if (open) {
            e.preventDefault();
            let last = options.length - 1;
            while (last >= 0 && options[last].disabled) last--;
            if (last >= 0) setHighlightIndex(last);
          }
          break;

        default:
          // Type-ahead: jump to first option starting with the typed char
          if (e.key.length === 1 && open) {
            const ch = e.key.toLowerCase();
            const idx = options.findIndex(
              (o, i) =>
                i > highlightIndex &&
                !o.disabled &&
                o.label.toLowerCase().startsWith(ch),
            );
            if (idx >= 0) {
              setHighlightIndex(idx);
            } else {
              // Wrap around
              const wrapIdx = options.findIndex(
                (o) => !o.disabled && o.label.toLowerCase().startsWith(ch),
              );
              if (wrapIdx >= 0) setHighlightIndex(wrapIdx);
            }
          }
          break;
      }
    },
    [disabled, open, openDropdown, selectOption, options, highlightIndex, optionAction],
  );

  /* ── Scroll highlighted into view ─────────── */

  useEffect(() => {
    if (!open || highlightIndex < 0) return;
    optionRefs.current[highlightIndex]?.scrollIntoView({
      block: "nearest",
    });
  }, [open, highlightIndex]);

  /* ── Render ───────────────────────────────── */

  const panel = open && pos ? (
    <div
      ref={panelRef}
      // For overlays that watch outside taps in the capture phase, before the
      // stopPropagation below can act (Studio's phone sheet).
      data-portaled-popover=""
      // The panel is portaled to <body>, so a pointerdown on it lands OUTSIDE
      // any modal/popover that dismisses on an outside pointerdown (e.g. the
      // chat composer popover). Stop it here so picking an option can't tear
      // down the surrounding overlay. `click` still bubbles → selection works.
      // Same guard ModelPickerModal uses for the same reason.
      onPointerDown={(e) => e.stopPropagation()}
      className={clsx(
        "z-popup flex overflow-hidden",
        "rounded-[var(--radius-md)] border border-[var(--border-emphasis)]",
        "shadow-2xl backdrop-blur-xl",
        // The search box stays beside the trigger as the list shrinks.
        flipped ? "origin-bottom flex-col-reverse" : "origin-top flex-col",
        "animate-in fade-in-0 zoom-in-95 duration-150",
      )}
      style={{
        position: "fixed",
        top: flipped ? undefined : pos.top,
        bottom: flipped
          ? window.innerHeight - pos.top
          : undefined,
        left: pos.left,
        width: pos.width,
        maxHeight: pos.maxHeight,
        background: PANEL_BG,
        boxShadow: PANEL_SHADOW,
      }}
    >
      {searchPlaceholder && (
        <input
          type="text"
          role="combobox"
          aria-label={searchPlaceholder}
          aria-expanded
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={highlightIndex >= 0 ? `select-opt-${highlightIndex}` : undefined}
          placeholder={searchPlaceholder}
          value={query}
          // On touch, show the list first: focusing would raise the keyboard over it.
          autoFocus={!window.matchMedia?.("(pointer: coarse)").matches}
          onChange={(e) => { setQuery(e.target.value); setHighlightIndex(0); }}
          onKeyDown={handleKeyDown}
          className={clsx(
            "touch-target w-full shrink-0 bg-transparent text-white placeholder:text-[var(--text-muted)] focus:outline-none",
            flipped ? "border-t" : "border-b",
            "border-[var(--border-default)]",
            s.option,
          )}
        />
      )}
      <div
        id={listboxId}
        role="listbox"
        aria-label={ariaLabel}
        aria-activedescendant={
          highlightIndex >= 0 ? `select-opt-${highlightIndex}` : undefined
        }
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
      >
      {query && options.length === 0 && (
        <p className={clsx("text-[var(--text-muted)]", s.option)}>No matches</p>
      )}
      {underHeadings(options, options.map((opt, i) => {
        const isSelected = opt.value === value;
        const isHighlighted = i === highlightIndex;
        const action = optionAction && !opt.disabled ? optionAction.render(opt) : null;
        const actionHint = action
          ? { "aria-keyshortcuts": "ArrowRight", "aria-description": `${optionAction!.label}: Right arrow` }
          : {};
        // Not the whole row: a disabled option's description says why it is disabled.
        const dim = opt.disabled && "opacity-40";
        const row = (
          <div
            key={opt.value}
            {...actionHint}
            id={`select-opt-${i}`}
            ref={(el) => { optionRefs.current[i] = el; }}
            role="option"
            aria-selected={isSelected}
            aria-disabled={opt.disabled || undefined}
            className={clsx(
              "flex cursor-pointer select-none items-center gap-2 rounded-[calc(var(--radius-md)-2px)] transition-colors",
              s.option,
              "touch-target",
              opt.disabled && "cursor-not-allowed",
              isSelected && "border border-cyan-300/20 bg-cyan-400/10 text-white",
              !isSelected && "border border-transparent text-white/80",
              isHighlighted && !isSelected && "bg-white/[0.06]",
              !isHighlighted && !isSelected && "hover:bg-white/[0.05]",
            )}
            onPointerEnter={() => setHighlightIndex(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { if (!opt.disabled) selectOption(opt); }}
          >
            {opt.icon && <span className={clsx("shrink-0", dim)}>{opt.icon}</span>}
            {opt.description ? (
              <span className="flex min-w-0 flex-1 flex-col">
                <span className={clsx("truncate", dim)} title={opt.label}>{opt.label}</span>
                <span className="text-white/50 [overflow-wrap:anywhere]">{opt.description}</span>
              </span>
            ) : (
              <span className={clsx("min-w-0 flex-1", opt.wrap ? "[overflow-wrap:anywhere]" : "truncate", dim)} title={opt.label}>{opt.label}</span>
            )}
            {isSelected && (
              <Check className={clsx("shrink-0 text-cyan-300", s.check)} />
            )}
          </div>
        );
        if (!action) return row;
        // The action sits beside the option, not inside it: an option's
        // descendants are presentational. Assistive tech gets it via Right arrow.
        return (
          <div key={opt.value} role="none" className="flex items-center gap-1"
            onPointerEnter={() => setHighlightIndex(i)}>
            <div className="min-w-0 flex-1">{row}</div>
            <span aria-hidden="true" className="shrink-0">{action}</span>
          </div>
        );
      }), s.option)}
      </div>
    </div>
  ) : null;

  const defaultTrigger = (
    <button
      ref={triggerRef}
      type="button"
      role="combobox"
      aria-expanded={open}
      aria-controls={listboxId}
      aria-haspopup="listbox"
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => (open ? closeDropdown() : openDropdown())}
      onKeyDown={handleKeyDown}
      className={clsx(
        "inline-flex w-full items-center justify-between gap-1.5",
        "rounded-[var(--radius-md)] border",
        "border-[var(--border-default)] bg-[var(--surface-0)]",
        "text-white transition-all duration-150",
        "focus:border-[var(--focus-border)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]",
        "disabled:cursor-not-allowed disabled:opacity-40",
        "touch-target",
        error && "border-red-400/40 focus:border-red-400/60 focus:ring-red-400/25",
        s.trigger,
        triggerClassName,
      )}
    >
      <span className={clsx("min-w-0 truncate", !selectedOption && "text-[var(--text-muted)]")}>
        {selectedOption ? (
          <span className="inline-flex items-center gap-1.5">
            {selectedOption.icon && <span className="shrink-0">{selectedOption.icon}</span>}
            {selectedOption.label}
          </span>
        ) : (
          placeholder
        )}
      </span>
      <ChevronDown
        className={clsx(
          "shrink-0 text-[var(--text-muted)] transition-transform duration-150",
          open && "rotate-180",
          s.chevron,
        )}
      />
    </button>
  );

  const customTrigger = renderTrigger ? (
    <button
      ref={triggerRef}
      type="button"
      role="combobox"
      aria-expanded={open}
      aria-controls={listboxId}
      aria-haspopup="listbox"
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (open) closeDropdown();
        else openDropdown();
      }}
      onKeyDown={handleKeyDown}
      className={clsx("inline-flex cursor-pointer focus:outline-none", triggerClassName)}
    >
      {renderTrigger({ open, selectedOption, disabled })}
    </button>
  ) : null;

  return (
    <div className={clsx("relative", className)}>
      {customTrigger ?? defaultTrigger}
      {portal && panel ? createPortal(panel, document.body) : panel}
    </div>
  );
}
