"use client";

import clsx from "clsx";
import { AlertTriangle, CircleHelp, RefreshCcw, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { formatRelativeTime, formatShortTimestamp } from "../_lib/dates";
import { computeFreshness } from "../_lib/freshness";

const STATE_STYLES = {
  fresh: "border-emerald-300/25 bg-emerald-400/10 text-emerald-100",
  stale: "border-amber-300/25 bg-amber-400/10 text-amber-100",
  error: "border-red-300/25 bg-red-400/10 text-red-100",
  unknown: "border-white/15 bg-white/[0.07] text-white/70",
} as const;

const STATE_LABELS = {
  fresh: "Fresh",
  stale: "Stale",
  error: "Error",
  unknown: "Unknown",
} as const;

const STATE_ICONS = {
  fresh: RefreshCcw,
  stale: AlertTriangle,
  error: XCircle,
  unknown: CircleHelp,
} as const;

export default function FreshnessIndicator({
  lastUpdated,
  staleAfterMs,
  hasError = false,
  className,
}: {
  lastUpdated: unknown;
  staleAfterMs?: number;
  hasError?: boolean;
  className?: string;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(interval);
  }, []);

  const freshness = computeFreshness(lastUpdated, { staleAfterMs, hasError, now });
  const Icon = STATE_ICONS[freshness.state];
  const relativeLabel =
    freshness.state === "error"
      ? "Refresh failed"
      : freshness.state === "unknown"
        ? "No data yet"
        : `Last updated ${formatRelativeTime(lastUpdated, now)}`;

  return (
    <span
      role="status"
      title={lastUpdated ? formatShortTimestamp(lastUpdated) : undefined}
      className={clsx(
        "inline-flex items-center gap-2 rounded-full border px-3 py-1 text-caption font-medium",
        STATE_STYLES[freshness.state],
        className
      )}
    >
      <Icon className={clsx("h-3.5 w-3.5", freshness.state === "fresh" && "animate-[spin_8s_linear_infinite]")} aria-hidden="true" />
      <span>{relativeLabel}</span>
      <span className="text-caption uppercase tracking-[0.18em] opacity-70">{STATE_LABELS[freshness.state]}</span>
    </span>
  );
}
