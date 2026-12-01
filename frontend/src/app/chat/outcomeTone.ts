/**
 * Shared outcome tones for chat cards (TASK-1979). One hue per outcome carries
 * the rim, glow and header wash. `OUTCOME_TONE` is the full-strength palette
 * used by AgentReportCard; `TOOL_OUTCOME_TONE` is the same hues at lower
 * intensity for tool-call cards, where success stays near-silent so a run of
 * ten calls doesn't glow green, and failed/running/interrupted stand out.
 *
 * Class strings are literal so Tailwind can see them.
 */
export type Outcome = "running" | "failed" | "interrupted" | "done";

export interface OutcomeTone {
  rim: string;
  glow: string;
  head: string;
  label: string;
  icon: string;
  disc: string;
}

export const OUTCOME_TONE: Record<Outcome, OutcomeTone> = {
  done: {
    rim: "border-emerald-400/45", glow: "shadow-[0_12px_36px_-16px_rgba(16,185,129,0.6)]",
    head: "from-emerald-500/35 via-emerald-500/[0.12]", label: "text-emerald-200",
    icon: "text-emerald-300", disc: "bg-emerald-500/20 ring-emerald-400/40",
  },
  failed: {
    rim: "border-rose-400/50", glow: "shadow-[0_12px_36px_-16px_rgba(244,63,94,0.6)]",
    head: "from-rose-500/35 via-rose-500/[0.12]", label: "text-rose-200",
    icon: "text-rose-300", disc: "bg-rose-500/20 ring-rose-400/40",
  },
  interrupted: {
    rim: "border-amber-400/40", glow: "shadow-[0_12px_36px_-16px_rgba(245,158,11,0.45)]",
    head: "from-amber-500/30 via-amber-500/[0.10]", label: "text-amber-200",
    icon: "text-amber-300", disc: "bg-amber-500/20 ring-amber-400/40",
  },
  running: {
    rim: "border-sky-400/45", glow: "shadow-[0_12px_36px_-16px_rgba(56,189,248,0.55)]",
    head: "from-sky-500/35 via-sky-500/[0.12]", label: "text-sky-200",
    icon: "text-sky-300", disc: "bg-sky-500/20 ring-sky-400/40",
  },
};

/** Lower-intensity tool-card variant: rim, glow and header wash only. */
export const TOOL_OUTCOME_TONE: Record<Outcome, Pick<OutcomeTone, "rim" | "glow" | "head">> = {
  done: {
    rim: "border-emerald-400/[0.16] hover:border-emerald-400/30",
    glow: "",
    head: "from-blue-400/[0.03] via-blue-400/[0.01]",
  },
  // Failed takes the agent report card's rim and glow on its near-black fill
  // (globals.css); no header wash, so only the edge reads red.
  failed: {
    rim: OUTCOME_TONE.failed.rim,
    glow: OUTCOME_TONE.failed.glow,
    head: "from-transparent",
  },
  interrupted: {
    rim: "border-amber-400/35",
    glow: "shadow-[0_8px_24px_-14px_rgba(245,158,11,0.4)]",
    head: "from-amber-500/20 via-amber-500/[0.06]",
  },
  running: {
    rim: "border-sky-400/45",
    glow: "shadow-[0_8px_24px_-14px_rgba(56,189,248,0.5)]",
    head: "from-sky-500/25 via-sky-500/[0.08]",
  },
};

/**
 * Frosted tool-card fill: a low-alpha white wash, slightly brighter at the top.
 * Deliberately no backdrop-filter — per-card backdrop filters made Chromium
 * recomposite every card on each live update (the all-cards flash, TASK-863).
 */
export const TOOL_CARD_GLASS = "bg-gradient-to-b from-white/[0.075] to-white/[0.04]";

/** Outcome of one tool call from its status and failure flag. */
export function toolOutcome(status: string | undefined, failed: boolean): Outcome {
  if (failed) return "failed";
  if (status === "interrupted") return "interrupted";
  if (status === "pending") return "running";
  return "done";
}
