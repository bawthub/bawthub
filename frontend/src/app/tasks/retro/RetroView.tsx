export const GPT_CACHE_COST_NOTE = "GPT subscription estimates using base rates exclude the cache-write premium.";

export const RETRO_BUTTON = "min-h-11 rounded-lg border border-white/15 px-3 text-body text-white/85 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:cursor-not-allowed disabled:opacity-40";
export const retroMoney = (n: number | null) => n === null ? "Unmeasured"
  : n > 0 && n < 0.01 ? "<$0.01"
  : n.toLocaleString(undefined, { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Coverage as text, only when some turns are missing the metric; full coverage says nothing. */
export const retroCoverageNote = (measured: number, turns: number) =>
  measured < turns ? `${measured}/${turns} turns measured` : null;
