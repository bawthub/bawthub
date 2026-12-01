import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { ArrowUpRight, Check, ChevronDown, ChevronUp, Copy, CornerDownLeft, Loader2, RotateCcw } from "lucide-react";
import { BotChip } from "@/app/chat/BotChip";
import { useBots, type BotRecord } from "@/lib/useBots";
import { useBotColors } from "@/app/chat/useBotColors";
import { getPalette, type BotColorMap } from "@/lib/botColorUtils";
import { navigationIconFor, type NavigationIconComponent } from "@/app/navigationIconRegistry";
import type { SearchResult } from "./SearchProvider";
import type { SearchSection } from "./useSearchResults";
import { CONTROL } from "./SearchControls";
import { resultKey } from "./searchState";
import SessionSearchRow from "./SessionSearchRow";
import { highlightRange } from "./messageQuery";
import { EXPANDED_TEXT_CLASS, isClamped, isSnippetTruncated } from "./messageExpansion";
import type { RowExpansion } from "./useRowExpansion";
import ResultTime from "./ResultTime";
import { TaskStatusBadge, TaskTag } from "@/app/tasks/TaskTag";
import { messageAuthorLabel } from "./messageAuthor";
import TaskFocusQuick from "@/app/(app)/(dashboard)/tasks/_components/TaskFocusQuick";

function Highlight({ text, query }: { text: string; query: string }) {
  const range = highlightRange(text, query);
  if (!range) return <>{text}</>;
  const [start, end] = range;
  return <>{text.slice(0, start)}<mark className="rounded-sm bg-sky-300/15 text-sky-100">{text.slice(start, end)}</mark>{text.slice(end)}</>;
}

/** Full message, plain text with preserved whitespace; scrolls internally to the first match. */
function ExpandedText({ text, query }: { text: string; query: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    const mark = box?.querySelector("mark");
    if (box && mark && mark.offsetTop + mark.offsetHeight > box.clientHeight) box.scrollTop = mark.offsetTop - box.clientHeight / 3;
  }, []);
  return <span ref={ref} data-spotlight-expanded="" className={EXPANDED_TEXT_CLASS}>
    <Highlight text={text} query={query} />
  </span>;
}

/** Snippet that can expand inline to `result.detail` when it's cut or line-clamped. */
function useExpandable(ref: RefObject<HTMLSpanElement | null>, result: SearchResult, open: boolean) {
  const [clamped, setClamped] = useState(false);
  const truncated = isSnippetTruncated(result.subtitle, result.detail);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || open || truncated || !result.detail) return;
    const measure = () => setClamped(isClamped(element));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, open, truncated, result.detail, result.subtitle]);
  return !!result.detail && (truncated || clamped);
}

async function copyText(value: string) {
  try { await navigator.clipboard.writeText(value); return true; } catch { /* HTTP fallback */ }
  const previous = document.activeElement as HTMLElement | null;
  const text = document.createElement("textarea");
  text.value = value;
  text.style.position = "fixed";
  text.style.opacity = "0";
  document.body.append(text);
  text.select();
  try { return document.execCommand("copy"); } finally { text.remove(); previous?.focus(); }
}

function CopyReference({ result }: { result: SearchResult }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <button type="button" className={`${CONTROL} mt-1 !px-3`} aria-label={status === "copied" ? "Reference copied" : status === "failed" ? "Copy failed; retry" : `Copy reference for ${result.task ? `${result.task.shortId} ` : ""}${result.title}`} title="Copy reference for a bot"
    onClick={async () => {
      setStatus(await copyText(result.copyRef!) ? "copied" : "failed");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setStatus("idle"), 1800);
    }}>
    {status === "copied" ? <Check className="h-4 w-4 text-emerald-300" /> : <Copy className={`h-4 w-4 ${status === "failed" ? "text-rose-300" : "text-white/60"}`} />}
  </button>;
}

interface RowProps {
  result: SearchResult;
  rowKey: string;
  providerId: string;
  icon: NavigationIconComponent;
  query: string;
  selected: boolean;
  expanded: boolean;
  bot?: BotRecord;
  colors: BotColorMap;
  onSelect: (result: SearchResult) => void;
  onToggle: (key: string) => void;
}

export function ResultRow({ result, rowKey, providerId, icon: Icon, query, selected, expanded, bot, colors, onSelect, onToggle }: RowProps) {
  const local = providerId === "locations";
  const path = result.location ? result.href : undefined;
  const snippetRef = useRef<HTMLSpanElement>(null);
  const expandable = useExpandable(snippetRef, result, expanded);
  const open = expanded && expandable;
  // The bot is the conversation; result.title is who wrote the message.
  const author = bot ? messageAuthorLabel(result, bot.slug) : null;
  return <div data-spotlight-key={rowKey} className={`group rounded-lg transition-colors ${selected ? "bg-sky-300/[0.09]" : "hover:bg-white/[0.04]"}`}>
    <div className="flex items-start gap-1">
      <button type="button" onClick={() => onSelect(result)} data-result-key={rowKey} aria-current={selected ? "true" : undefined}
        className="flex min-h-11 min-w-0 flex-1 items-start gap-2 rounded-lg px-2 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-sky-300">
        <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${local ? "text-sky-200/80" : "text-white/60"}`} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {bot ? <>{author && <><span className="break-words text-body font-medium leading-5 text-white/90"><Highlight text={author} query={query} /></span><span className="text-caption text-white/50">in</span></>}<BotChip name={bot.name || bot.slug} avatar={bot.avatar} avatarRender={bot.avatar_render} palette={getPalette(colors, bot.color)} size="xs" uppercase={false} /></>
              : <>{result.task && <TaskTag shortId={result.task.shortId}><Highlight text={result.task.shortId} query={query} /></TaskTag>}
                <span className="min-w-0 break-words text-body font-medium leading-5 text-white/90"><Highlight text={result.title} query={query} /></span></>}
            {result.task && <TaskStatusBadge status={result.task.status} />}
            {!bot && result.badge && <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-caption text-white/65">{result.badge}</span>}
            {result.timestamp != null && <ResultTime value={result.timestamp} className="ml-auto text-white/55" />}
          </span>
          {open ? <ExpandedText text={result.detail!} query={query} />
            : result.subtitle && <span ref={snippetRef} className={`mt-1 block break-words text-body leading-5 text-white/65 ${providerId === "messages" ? "line-clamp-3" : "line-clamp-2"}`}><Highlight text={result.subtitle} query={query} /></span>}
          {path && <span className="mt-1 flex items-center gap-1.5 text-caption text-white/50"><span className="truncate">{path}</span>{result.location?.external && <span className="shrink-0">· External</span>}</span>}
        </span>
        {local && (result.location?.external ? <ArrowUpRight className="mt-0.5 h-4 w-4 shrink-0 text-white/55" aria-label="Opens in a new tab" /> : <CornerDownLeft className={`mt-0.5 hidden h-4 w-4 shrink-0 text-sky-200 sm:block ${selected ? "opacity-100" : "opacity-0 group-hover:opacity-60"}`} aria-hidden />)}
      </button>
      {result.task?.id && <TaskFocusQuick task={{ ...result.task, id: result.task.id }} className="mt-2" listZClassName="z-[2100]" />}
      {result.copyRef && <CopyReference result={result} />}
    </div>
    {expandable && <button type="button" data-expand-toggle aria-expanded={open} onClick={() => onToggle(rowKey)} title={open ? "Collapse (←)" : "Expand (→)"}
      className="-mt-2 ml-8 flex min-h-7 items-center gap-1 rounded-md px-2 text-caption font-medium text-sky-200 hover:bg-white/[0.06] hover:text-sky-100 focus-visible:outline-2 focus-visible:outline-sky-300 pointer-coarse:min-h-11">
      {open ? <><ChevronUp className="h-3.5 w-3.5" aria-hidden />Show less</> : <><ChevronDown className="h-3.5 w-3.5" aria-hidden />Show full message</>}
    </button>}
  </div>;
}

interface Props {
  sections: SearchSection[];
  query: string;
  selectedKey?: string;
  /** Open rows, owned by Spotlight so →/← can drive them; only explicit actions change it. */
  expansion: RowExpansion;
  onSelect: (result: SearchResult) => void;
  onDetails: (result: SearchResult) => void;
}

export default function SearchResults({ sections, query, selectedKey, expansion, onSelect, onDetails }: Props) {
  const { bots } = useBots();
  const colors = useBotColors();
  return <div>{sections.filter((section) => section.loading || section.error || section.results.length).map((section) => {
    const { provider, results, totalCount, loading, error } = section;
    const local = provider.id === "locations";
    return <section key={provider.id} aria-label={provider.label} className="mb-3 rounded-xl border border-sky-200/[0.12] p-1 last:mb-0">
      <div className="flex min-h-8 items-center gap-2 px-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="text-caption font-semibold tracking-wide text-white/75">{local && !query ? "QUICK NAVIGATION" : provider.id === "sessions" && !query ? "RECENT SESSIONS" : provider.label.toUpperCase()}</h2>
          {loading ? <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin text-white/60" aria-label={`Searching ${provider.label}`} /> : <span className="text-caption tabular-nums text-white/55">{totalCount === results.length ? totalCount.toLocaleString() : `${results.length} / ${totalCount.toLocaleString()}`}</span>}
        </div>
      </div>
      {loading && !results.length && <div className="space-y-3 px-3 py-4" role="status" aria-label={`Searching ${provider.label}`}>
        <div className="h-3 w-2/3 rounded bg-white/[0.07] motion-safe:animate-pulse" /><div className="h-3 w-1/2 rounded bg-white/[0.04]" />
      </div>}
      {error && <div role="status" className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <span className="text-body text-rose-200">Couldn’t search {provider.label.toLowerCase()}.</span>
        <button type="button" onClick={section.retry} className={`${CONTROL} flex items-center gap-2`}><RotateCcw className="h-4 w-4" />Retry</button>
      </div>}
      {results.map((result) => {
        const key = resultKey(provider.id, result);
        const selected = selectedKey === key;
        if (result.session) return <SessionSearchRow key={key} rowKey={key} result={result} selected={selected}
          bot={bots.find((item) => item.slug === result.session?.botId)} colors={colors} onSelect={onSelect} onDetails={onDetails} />;
        const bot = provider.id === "messages" ? bots.find((item) => item.slug === result.badge) : undefined;
        return <ResultRow key={key} result={result} rowKey={key} providerId={provider.id} icon={result.location ? navigationIconFor(result.location.icon) : provider.icon} query={query} selected={selected}
          expanded={expansion.expandedKeys.includes(key)} bot={bot} colors={colors} onSelect={onSelect} onToggle={expansion.toggle} />;
      })}
      {results.length < totalCount && <button type="button" disabled={loading} onClick={section.more} className={`${CONTROL} mt-1 w-full text-center disabled:opacity-50`}>Show more {provider.label.toLowerCase()} <span className="text-white/55">· {(totalCount - results.length).toLocaleString()} remaining</span></button>}
    </section>;
  })}</div>;
}
