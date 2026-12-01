import clsx from "clsx";
import type { ReactNode } from "react";

export type BadgeTone = "good" | "warn" | "bad" | "neutral" | "stale" | "info";
type BadgeSize = "sm" | "md";

interface BadgeProps {
  tone: BadgeTone;
  children: ReactNode;
  icon?: ReactNode;
  size?: BadgeSize;
  className?: string;
}

const TONE_CLASSES: Record<BadgeTone, string> = {
  good: "border-emerald-300/30 bg-emerald-400/10 text-emerald-100",
  warn: "border-amber-300/30 bg-amber-400/10 text-amber-100",
  bad: "border-red-300/30 bg-red-400/10 text-red-100",
  neutral: "border-cyan-300/30 bg-cyan-400/10 text-cyan-100",
  stale: "border-white/15 bg-white/[0.07] text-white/75",
  info: "border-blue-300/30 bg-blue-400/10 text-blue-100",
};

const SIZE_CLASSES: Record<BadgeSize, string> = {
  sm: "text-caption px-2 py-0.5",
  md: "text-caption px-2.5 py-1",
};

export function Badge({
  tone,
  children,
  icon,
  size = "sm",
  className,
}: BadgeProps) {
  return (
    <span
      className={clsx(
        "inline-flex items-center gap-1.5 rounded-full border font-medium",
        TONE_CLASSES[tone],
        SIZE_CLASSES[size],
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}
