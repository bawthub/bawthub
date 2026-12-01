"use client";

import clsx from "clsx";

export default function LoadingState({
  label = "Loading",
  className,
}: {
  label?: string;
  className?: string;
}) {
  return (
    <div className={clsx("rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-5", className)}>
      <div className="h-3 w-24 animate-pulse rounded-full bg-white/10" />
      <div className="mt-3 h-10 animate-pulse rounded-xl bg-white/[0.06]" />
      <p className="mt-3 text-caption text-white/45">{label}</p>
    </div>
  );
}
