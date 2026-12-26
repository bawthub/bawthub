import { useBotIcon } from "@/lib/bots/useBotIcon";
import type { DiffOwnership } from "./attribution";

/** File-level live-ownership summary (hunk-level detail stays inside DiffView). */
export default function OwnershipStrip({ ownership, wrap = false }: { ownership: DiffOwnership; wrap?: boolean }) {
  const botIcon = useBotIcon();
  const tone = ownership.state === "owned"
    ? "border-emerald-400/15 bg-emerald-400/[0.06]"
    : ownership.state === "shared"
      ? "border-amber-400/15 bg-amber-400/[0.06]"
      : "border-violet-400/15 bg-violet-400/[0.06]";
  const detail = ownership.candidates.length > 0
    ? ownership.candidates.map((candidate, i) => <span key={i}>{i > 0 && " · "}{botIcon(candidate.botId)} {candidate.botId ?? "turn"} · {candidate.taskLabels.join(", ") || candidate.confidence}</span>)
    : "No durable turn matched these current changes";
  const coverage = ownership.candidates[0]?.dirtyCoverage;
  return (
    <div className={`flex min-w-0 items-center gap-2 border-b px-2 py-1.5 ${wrap ? "flex-wrap text-caption" : "text-caption"} ${tone}`}>
      <span className="shrink-0 font-semibold uppercase tracking-[0.12em] text-white/70">{ownership.state}</span>
      <span className={`shrink-0 ${wrap ? "text-white/50" : "text-white/30"}`}>{ownership.repository}</span>
      <span className={`min-w-0 flex-1 text-white/60 ${wrap ? "break-words" : "truncate"}`}>{detail}</span>
      {coverage != null && (
        <span className="shrink-0 tabular-nums text-white/45">{Math.round(coverage * 100)}%<span className="sr-only"> of current changes matched</span></span>
      )}
    </div>
  );
}
