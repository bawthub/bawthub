import type { ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import type { SearchProvider } from "./SearchProvider";
import { TIME_RANGES } from "./facets";
import type { SearchSection } from "./useSearchResults";
import type { SessionStatusFilter } from "./providers/SessionsProvider";

export const CONTROL = "min-h-11 rounded-lg px-3 text-body text-white/75 transition-colors hover:bg-white/[0.07] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300";

interface Props {
  providers: SearchProvider[];
  sections: SearchSection[];
  scope: string;
  onScope: (value: string) => void;
  sources: string[];
  onSources: (value: string[]) => void;
  expanded: boolean;
  onExpanded: () => void;
  matchMode: string;
  sortBy: string;
  timeRange: string;
  onMatchMode: (value: string) => void;
  onSort: (value: string) => void;
  onTimeRange: (value: string) => void;
  onReset: () => void;
  filtered: boolean;
  sessionStatus: SessionStatusFilter;
  onSessionStatus: (value: SessionStatusFilter) => void;
  /** From/In facets, shown while Messages is searched. */
  messageFilters?: ReactNode;
}

export default function SearchControls(props: Props) {
  const { providers, sections, scope, onScope, sources, onSources, expanded, onExpanded } = props;
  const contentActive = scope === "all" ? sources.some((id) => id !== "locations") : scope !== "locations";
  const messagesActive = scope === "messages" || (scope === "all" && sources.includes("messages"));
  const dateActive = providers.some((provider) => provider.timeRanges?.length && (scope === "all" ? sources.includes(provider.id) : scope === provider.id));
  return <div className="relative z-10 flex shrink-0 flex-col border-b border-white/10">
    <div className="flex min-w-0 items-center gap-1 px-2 pb-1 sm:px-3">
      <div role="group" aria-label="Search scope" className="flex min-w-0 flex-1 gap-1 overflow-x-auto overscroll-x-contain [mask-image:linear-gradient(to_right,black_90%,transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:grid sm:grid-cols-6 sm:overflow-visible sm:[mask-image:none]">
        {[{ id: "all", label: "All", icon: null }, ...providers].map((source) => {
          const section = sections.find((item) => item.provider.id === source.id);
          return <button key={source.id} type="button" aria-label={source.label} aria-pressed={scope === source.id}
            onClick={() => onScope(source.id)}
            className={`${CONTROL} flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap !px-3 sm:min-w-0 sm:!px-1.5 ${scope === source.id ? "bg-sky-300/10 !text-sky-100" : ""}`}>
            <span>{source.label}</span>
            {section && section.totalCount > 0 && <span className="sr-only">{section.totalCount.toLocaleString()} results</span>}
          </button>;
        })}
      </div>
      <button type="button" aria-label="Search filters" title="Search filters" aria-expanded={expanded} aria-controls="spotlight-filters" onClick={onExpanded}
        className={`${CONTROL} relative flex !w-11 shrink-0 items-center justify-center !px-0 ${expanded ? "bg-white/[0.08]" : ""}`}>
        <SlidersHorizontal className="h-4 w-4" aria-hidden />
        {props.filtered && <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-sky-300"><span className="sr-only">Filters active</span></span>}
      </button>
    </div>
    {expanded && <div id="spotlight-filters" className="absolute right-2 top-full z-20 w-[calc(100%-1rem)] max-h-[min(50dvh,24rem)] space-y-3 overflow-y-auto overscroll-contain rounded-xl border border-white/15 bg-slate-900/95 p-3 shadow-xl sm:w-[min(36rem,calc(100%-1rem))] lg:w-[22rem] lg:max-h-[min(55dvh,22rem)]">
      <fieldset>
        <legend className="mb-1 text-caption font-medium text-white/80">Include in All</legend>
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
          {providers.map((provider) => {
            const checked = sources.includes(provider.id);
            return <label key={provider.id} className={`${CONTROL} flex cursor-pointer items-center gap-1.5 !px-2 bg-white/[0.025]`}>
              <input type="checkbox" checked={checked} className="h-4 w-4 accent-sky-300" disabled={checked && sources.length === 1}
                onChange={() => onSources(checked ? sources.filter((id) => id !== provider.id) : providers.filter((item) => item.id === provider.id || sources.includes(item.id)).map((item) => item.id))} />
              {provider.label}
            </label>;
          })}
        </div>
      </fieldset>
      {contentActive ? <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-2">
        <label className="text-caption font-medium text-white/70">Order
          <select aria-label="Content order" value={props.sortBy} onChange={(e) => props.onSort(e.target.value)} className="mt-1 block min-h-11 w-full rounded-lg border border-white/15 bg-slate-900 px-2 text-body text-white focus-visible:outline-2 focus-visible:outline-sky-300">
            <option value="relevance">Best matches</option><option value="recent">Newest first</option><option value="oldest">Oldest loaded</option><option value="title">A–Z loaded</option>
          </select>
        </label>
        {dateActive && <label className="text-caption font-medium text-white/70">Date
          <select aria-label="Content date" value={props.timeRange} onChange={(e) => props.onTimeRange(e.target.value)} className="mt-1 block min-h-11 w-full rounded-lg border border-white/15 bg-slate-900 px-2 text-body text-white focus-visible:outline-2 focus-visible:outline-sky-300">
            {TIME_RANGES.map((range) => <option key={range.id} value={range.id}>{range.id === "all" ? "Any time" : range.description}</option>)}
          </select>
        </label>}
        {messagesActive && <label className="text-caption font-medium text-white/70">Matching
          <select aria-label="Message matching" value={props.matchMode} onChange={(e) => props.onMatchMode(e.target.value)} className="mt-1 block min-h-11 w-full rounded-lg border border-white/15 bg-slate-900 px-2 text-body text-white focus-visible:outline-2 focus-visible:outline-sky-300">
            <option value="trgm">Exact characters</option><option value="fts">Related words</option>
          </select>
        </label>}
      </div> : null}
      {messagesActive && props.messageFilters}
      <div className="flex items-end gap-2">
        {(scope === "sessions" || scope === "all" && sources.includes("sessions")) && <label className="min-w-0 flex-1 text-caption font-medium text-white/70">Session status
          <select aria-label="Session status" value={props.sessionStatus} onChange={(e) => props.onSessionStatus(e.target.value as SessionStatusFilter)} className="mt-1 block min-h-11 w-full rounded-lg border border-white/15 bg-slate-900 px-2 text-body text-white focus-visible:outline-2 focus-visible:outline-sky-300">
            <option value="all">Active & archived</option><option value="active">Active only</option><option value="archived">Archived only</option>
          </select>
        </label>}
        <button type="button" onClick={props.onReset} className={`${CONTROL} shrink-0`}>Reset</button>
      </div>
    </div>}
  </div>;
}
