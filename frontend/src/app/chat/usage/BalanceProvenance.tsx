import type { UsageBalance } from "../useUsage";

/** A GET/report timestamp is not evidence that an anchored ledger changed. */
export default function BalanceProvenance({ balance }: { balance: UsageBalance }) {
  if (balance.source !== "bawt_recorded_estimate") return null;
  const timestamp = balance.updated_at;
  const date = timestamp != null && Number.isFinite(timestamp) && timestamp > 0
    ? new Date(timestamp * 1000) : null;
  const updated = date && Number.isFinite(date.getTime()) ? date : null;
  return (
    <div className="mt-2 space-y-1 text-caption leading-relaxed text-white/65">
      <p>App-recorded estimate, not a live provider balance.</p>
      <p>{updated ? <>Last ledger update: <time dateTime={updated.toISOString()}>{updated.toLocaleString()}</time>.</>
        : "Last ledger update unavailable."}</p>
    </div>
  );
}
