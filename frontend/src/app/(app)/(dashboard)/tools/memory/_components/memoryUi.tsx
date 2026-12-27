import { Loader2 } from "lucide-react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

export const inp =
  "w-full rounded-2xl border border-white/10 bg-white/[0.03] px-3 py-1.5 text-body text-white outline-none placeholder:text-white/30 focus:border-cyan-300/40";

export const panel = "rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3";

/** A small text control: "3 messages", "Earlier updates". */
export const textToggle =
  "inline-flex min-h-11 items-center gap-1.5 rounded-lg text-caption text-white/65 hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300 @xl:min-h-9";

export const textLink = "inline-flex min-h-11 items-center gap-1.5 text-caption font-medium text-cyan-200 hover:underline @xl:min-h-9";

export function Btn({
  children, disabled, busy, tone = "neutral", className: extra = "", ...rest
}: ComponentPropsWithoutRef<"button"> & {
  children: ReactNode; busy?: boolean; tone?: "neutral" | "danger" | "accent";
}) {
  const c: Record<string, string> = {
    neutral: "border-white/12 bg-white/[0.05] text-white/75 hover:bg-white/[0.08]",
    accent: "border-cyan-400/30 bg-cyan-500/10 text-cyan-100 hover:bg-cyan-500/15",
    danger: "border-red-400/25 bg-red-500/10 text-red-100 hover:bg-red-500/15",
  };
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      className={`touch-hit inline-flex items-center justify-center gap-1.5 rounded-2xl border px-2.5 py-1.5 text-caption font-medium transition disabled:opacity-40 disabled:pointer-events-none ${c[tone]} ${extra}`}
    >
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
      {children}
    </button>
  );
}

/** Text with every match of `query` marked. */
export function HighlightText({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return (
    <>
      {text.split(new RegExp(`(${escaped})`, "gi")).map((part, i) =>
        part.toLowerCase() === query.toLowerCase()
          ? <mark key={i} className="rounded-sm bg-cyan-400/30 px-0.5 text-cyan-100">{part}</mark>
          : part)}
    </>
  );
}
