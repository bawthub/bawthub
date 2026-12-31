"use client";

import clsx from "clsx";
import { SecretField } from "./SecretField";
import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  type InputHTMLAttributes,
  type Ref,
  type TextareaHTMLAttributes,
} from "react";

const BASE_CLASSES = clsx(
  "w-full rounded-[var(--radius-md)]",
  "border border-[var(--border-default)] bg-[var(--surface-0)]",
  "px-3 py-2 text-body text-white",
  "placeholder:text-[var(--text-muted)]",
  "focus:border-[var(--focus-border)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]",
  "transition-colors duration-150",
  "touch-target",
);

const ERROR_CLASSES = "border-red-400/40 focus:border-red-400/60 focus:ring-red-400/25";

/* ── Input ────────────────────────────────────── */

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  error?: boolean;
  /** A key, token or client secret: see SecretField. Never an account password. */
  secret?: boolean;
  /** React 19 passes ref as a prop; it reaches the <input> through the spread. */
  ref?: Ref<HTMLInputElement>;
}

export function Input({ error, secret, className, ...props }: InputProps) {
  const classes = clsx(BASE_CLASSES, error && ERROR_CLASSES, className);
  return secret ? <SecretField className={classes} {...props} /> : <input className={classes} {...props} />;
}

/* ── Textarea ─────────────────────────────────── */

const LINE_HEIGHT_PX = 24; // text-body leading-normal = 1.5rem

// Browser-feature detection for the `field-sizing: content` CSS property.
// IMPORTANT: this MUST NOT be referenced inside the component's render output
// because it evaluates differently on server (no `CSS`) vs. client (Chrome
// 123+ etc.), which would cause a hydration mismatch on every <Textarea>.
// We only consult it inside `useEffect` to decide whether to enable the JS
// fallback resize. The style object always emits `field-sizing: content`
// unconditionally — browsers that don't support it just ignore the unknown
// property, which keeps SSR and CSR markup identical.
const supportsFieldSizing =
  typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  error?: boolean;
  /** Enable auto-grow: textarea expands to fit content */
  autoGrow?: boolean;
  /** Minimum visible rows when autoGrow is enabled (default: 2) */
  minRows?: number;
  /** Maximum rows before scrolling when autoGrow is enabled */
  maxRows?: number;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  function Textarea(
    { error, autoGrow, minRows = 2, maxRows, className, style, onChange, value, ...props },
    forwardedRef,
  ) {
    const internalRef = useRef<HTMLTextAreaElement>(null);
    const ref = (forwardedRef ?? internalRef) as React.RefObject<HTMLTextAreaElement>;

    const minH = minRows * LINE_HEIGHT_PX;
    const maxH = maxRows ? maxRows * LINE_HEIGHT_PX : undefined;

    // JS fallback resize (only used when field-sizing is not supported)
    const jsResize = useCallback(() => {
      const el = ref.current;
      if (!el || !autoGrow || supportsFieldSizing) return;
      // Temporarily hide overflow to avoid flicker during measurement
      el.style.overflow = "hidden";
      el.style.height = "auto";
      const target = maxH ? Math.min(el.scrollHeight, maxH) : el.scrollHeight;
      el.style.height = `${Math.max(target, minH)}px`;
      el.style.overflow = target >= (maxH ?? Infinity) ? "auto" : "hidden";
    }, [autoGrow, minH, maxH, ref]);

    // Re-measure when value changes (controlled components)
    useEffect(() => {
      jsResize();
    }, [value, jsResize]);

    // Also measure on mount
    useEffect(() => {
      jsResize();
    }, [jsResize]);

    const handleChange = useCallback(
      (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        onChange?.(e);
        // Schedule resize after React updates the DOM
        requestAnimationFrame(jsResize);
      },
      [onChange, jsResize],
    );

    // Build styles for autoGrow mode.
    // We always emit `field-sizing: content` so SSR and CSR markup match
    // exactly (see comment on `supportsFieldSizing` above). Browsers that
    // don't support the property ignore it; for those, `jsResize` is gated
    // on the runtime check and will take over via inline height assignments.
    const growStyle: React.CSSProperties | undefined = autoGrow
      ? {
          fieldSizing: "content" as never,
          minHeight: `${minH}px`,
          ...(maxH ? { maxHeight: `${maxH}px` } : {}),
          ...style,
        }
      : style;

    return (
      <textarea
        ref={ref}
        value={value}
        onChange={autoGrow ? handleChange : onChange}
        className={clsx(
          BASE_CLASSES,
          autoGrow ? "resize-none" : "resize-y",
          autoGrow && maxH ? "overflow-y-auto" : undefined,
          error && ERROR_CLASSES,
          className,
        )}
        style={growStyle}
        {...props}
      />
    );
  },
);


