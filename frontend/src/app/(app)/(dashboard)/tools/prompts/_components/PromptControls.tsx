import { Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { formatShortTimestamp } from "@/lib/dates";
import type { PromptVersion } from "@/app/tools/api";

export function Btn({
  children,
  disabled,
  busy = false,
  onClick,
  tone = "neutral",
  small = false,
  className = "",
}: {
  children: ReactNode;
  disabled?: boolean;
  busy?: boolean;
  onClick?: () => void | Promise<void>;
  tone?: "neutral" | "danger" | "accent";
  small?: boolean;
  className?: string;
}) {
  const colors =
    tone === "danger"
      ? "border-red-300/25 bg-red-400/10 text-red-200 hover:bg-red-400/15"
      : tone === "accent"
        ? "border-cyan-300/30 bg-cyan-400/10 text-cyan-100 hover:bg-cyan-400/15"
        : "border-white/12 bg-white/[0.05] text-white/80 hover:bg-white/[0.08]";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-xl border px-3 text-body font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60 disabled:pointer-events-none disabled:opacity-40 ${colors} ${small ? "sm:min-h-9 sm:min-w-0 sm:rounded-lg sm:px-2.5 sm:text-caption" : ""} ${className}`}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
      {children}
    </button>
  );
}

export function VersionCard({ version, onRestore }: { version: PromptVersion; onRestore?: () => void }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-white/8 bg-white/[0.025] px-3 py-2.5">
      <div className="min-w-0">
        <div className="text-body font-medium text-white/80">v{version.version}</div>
        <div className="truncate text-caption text-white/40">
          {formatShortTimestamp(version.created_at)}
          {version.change_note ? ` — ${version.change_note}` : ""}
        </div>
      </div>
      {onRestore && <button
        type="button"
        onClick={onRestore}
        className="min-h-11 shrink-0 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-caption text-white/60 transition hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60 sm:min-h-9"
      >
        Load
      </button>}
    </div>
  );
}
