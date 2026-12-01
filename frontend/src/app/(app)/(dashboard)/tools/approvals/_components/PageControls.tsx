import type { PageInfo } from "../_lib/useGovernance";
export default function PageControls({ label, info, busy, onPage }: { label: string; info: PageInfo; busy: boolean; onPage: (direction: -1 | 1) => void }) {
  return <div className="flex flex-wrap items-center gap-2 py-2 text-caption text-white/60">
    <span>{label}: {info.loaded ? `${info.offset + 1}–${info.offset + info.loaded}` : "0"} of {info.total ?? "unknown"}{info.partial ? " · partial page" : " · all rows loaded"}</span>
    {info.total === null ? <span className="text-amber-300">Legacy/unavailable pagination; this is not a full audit.</span> : <>
      <button type="button" disabled={busy || info.offset === 0} onClick={() => onPage(-1)} className="min-h-11 rounded border border-white/10 px-3 disabled:opacity-40">Previous {label}</button>
      <button type="button" disabled={busy || !info.hasMore} onClick={() => onPage(1)} className="min-h-11 rounded border border-white/10 px-3 disabled:opacity-40">Next {label}</button>
    </>}
  </div>;
}
