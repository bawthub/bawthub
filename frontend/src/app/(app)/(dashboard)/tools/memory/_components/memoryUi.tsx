import { Loader2 } from "lucide-react";
import type { ReactNode } from "react";

export const inp =
  "w-full rounded-2xl border border-white/10 bg-white/[0.03] px-3 py-1.5 text-body text-white outline-none placeholder:text-white/30 focus:border-cyan-300/40";

export function Btn({
  children, disabled, busy, onClick, tone = "neutral", className: extra = "",
}: {
  children: ReactNode; disabled?: boolean; busy?: boolean;
  onClick?: () => void | Promise<void>; tone?: "neutral" | "danger" | "accent";
  className?: string;
}) {
  const c: Record<string, string> = {
    neutral: "border-white/12 bg-white/[0.05] text-white/75 hover:bg-white/[0.08]",
    accent: "border-cyan-400/30 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/15",
    danger: "border-red-400/25 bg-red-500/10 text-red-100 hover:bg-red-500/15",
  };
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      className={`touch-hit inline-flex items-center justify-center gap-1.5 rounded-2xl border px-2.5 py-1.5 text-caption font-medium transition disabled:opacity-40 disabled:pointer-events-none ${c[tone]} ${extra}`}
    >
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
      {children}
    </button>
  );
}
