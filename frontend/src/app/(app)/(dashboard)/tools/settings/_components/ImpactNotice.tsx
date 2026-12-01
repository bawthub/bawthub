"use client";

import clsx from "clsx";
import { Info, AlertTriangle, ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";

export type ImpactTone = "info" | "warn" | "danger";

/**
 * Small inline notice, typically rendered inside a `<SettingRow>` to explain
 * what happens when a control is changed (e.g. "Takes effect in <5s" or
 * "Restarts all bots").
 *
 * Tones map to existing badge colors used throughout the dashboard.
 */
export default function ImpactNotice({
  tone = "info",
  className,
  children,
}: {
  tone?: ImpactTone;
  className?: string;
  children: ReactNode;
}) {
  const variants = {
    info: {
      classes: "border-cyan-300/25 bg-cyan-500/10 text-cyan-100",
      Icon: Info,
    },
    warn: {
      classes: "border-amber-300/25 bg-amber-500/10 text-amber-100",
      Icon: AlertTriangle,
    },
    danger: {
      classes: "border-red-300/25 bg-red-500/10 text-red-100",
      Icon: ShieldAlert,
    },
  } as const;

  const { classes, Icon } = variants[tone];

  return (
    <div
      role="note"
      className={clsx(
        "inline-flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-caption leading-snug",
        classes,
        className
      )}
    >
      <Icon className="mt-px h-3 w-3 shrink-0" />
      <span>{children}</span>
    </div>
  );
}
