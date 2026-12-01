"use client";

import { AlertTriangle, CheckCircle2, CircleHelp, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { Badge, type BadgeTone } from "@/lib/ui";
import type { HealthTone } from "../_lib/health";

const TONE_MAP: Record<HealthTone, BadgeTone> = {
  good: "good",
  warn: "warn",
  bad: "bad",
  neutral: "neutral",
  stale: "stale",
};

const BADGE_ICONS = {
  good: CheckCircle2,
  warn: AlertTriangle,
  bad: XCircle,
  neutral: CircleHelp,
  stale: CircleHelp,
} as const;

export default function StatusBadge({
  children,
  tone,
  className,
  icon,
}: {
  children: ReactNode;
  tone: HealthTone;
  className?: string;
  icon?: ReactNode;
}) {
  const Icon = BADGE_ICONS[tone];

  return (
    <Badge
      tone={TONE_MAP[tone]}
      size="md"
      icon={icon ?? <Icon className="h-3.5 w-3.5" aria-hidden="true" />}
      className={className}
    >
      {children}
    </Badge>
  );
}
