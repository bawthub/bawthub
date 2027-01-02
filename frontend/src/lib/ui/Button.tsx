"use client";

import clsx from "clsx";
import { Loader2 } from "lucide-react";
import type { ComponentPropsWithRef, ReactNode } from "react";
import { busyClick } from "../pressFeedback";

type ButtonVariant =
  | "primary"
  | "secondary"
  | "ghost"
  | "danger"
  | "warning"
  | "accent"
  | "icon";
type ButtonSize = "sm" | "md" | "lg";

interface ButtonProps extends ComponentPropsWithRef<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  children?: ReactNode;
}

// The raised look lives in globals.css (btn-raised). `ghost` is the flat, unpicked
// half of a two-way switch, never an ordinary action.
const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary: "border btn-raised btn-go",
  secondary: "border btn-raised",
  ghost:
    "border border-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-1)] hover:text-white",
  danger: "border btn-raised btn-danger",
  warning: "border btn-raised btn-warn",
  accent: "border btn-raised btn-info",
  icon: "border btn-raised",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: "px-2.5 py-1 text-caption",
  md: "px-3.5 py-2 text-caption font-medium",
  lg: "px-4 py-2.5 text-body font-medium",
};

const ICON_SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: "h-7 w-7",
  md: "h-8 w-8",
  lg: "h-9 w-9",
};

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  disabled,
  className,
  children,
  onClick,
  ...props
}: ButtonProps) {
  const isIcon = variant === "icon";

  return (
    <button
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={clsx(
        "inline-flex items-center justify-center gap-1.5",
        "rounded-[var(--radius-md)]",
        "transition-all duration-150",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]",
        "active:scale-[0.97]",
        "disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100",
        VARIANT_CLASSES[variant],
        isIcon ? clsx(ICON_SIZE_CLASSES[size], "touch-target") : SIZE_CLASSES[size],
        className,
      )}
      {...props}
      // A handler that returns its promise locks the button until it settles.
      onClick={onClick && ((event) => busyClick(event, () => onClick(event)))}
    >
      {loading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : (
        children
      )}
    </button>
  );
}
