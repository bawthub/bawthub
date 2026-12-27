"use client";

import { Loader2, Sparkles } from "lucide-react";
import type { ReactNode } from "react";

interface ProfileSummaryCardProps {
  summary?: string | null;
  updatedAt?: string | null;
  rebuilding: boolean;
  rebuildMessage: string | null;
  rebuildError: boolean;
  /** Left out for someone who can't rebuild it: no button. */
  onRebuild?: () => void;
  rebuildDisabled?: boolean;
  children?: ReactNode;
}

export default function ProfileSummaryCard({ summary, updatedAt, rebuilding, rebuildMessage, rebuildError, onRebuild, rebuildDisabled, children }: ProfileSummaryCardProps) {
  return (
    <section className="tools-emphasis-panel overflow-hidden rounded-2xl border border-white/10 bg-black/20">
      <div className="border-b border-white/10 p-4 @md:p-5">
        <div className="flex flex-col gap-3 @[34rem]:flex-row @[34rem]:items-start @[34rem]:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-violet-300" />
              <h2 className="text-reading font-semibold text-white">Profile summary</h2>
            </div>
            <p className="mt-1 text-body text-white/55">
              {updatedAt
                ? `Updated ${new Date(updatedAt).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" })}`
                : "Generated automatically from this profile’s attributes."}
            </p>
          </div>
          {onRebuild && <button
            type="button"
            onClick={onRebuild}
            disabled={rebuilding || rebuildDisabled}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-violet-300/30 bg-violet-400/10 px-4 text-body font-medium text-violet-100 transition hover:bg-violet-400/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-300 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {rebuilding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            {rebuilding ? "Rebuilding…" : "Rebuild profile"}
          </button>}
        </div>
        {rebuildMessage && (
          <p role={rebuildError ? "alert" : "status"} className={`mt-3 text-body ${rebuildError ? "text-red-300" : "text-violet-200"}`}>
            {rebuildMessage}
          </p>
        )}
      </div>
      <div className="space-y-3 p-4 @md:p-5">
        {summary !== undefined && (summary
          ? <p className="whitespace-pre-wrap break-words text-reading leading-7 text-white/80">{summary}</p>
          : <p className="text-body italic text-white/65">No summary is available yet.</p>)}
        {children}
      </div>
    </section>
  );
}
