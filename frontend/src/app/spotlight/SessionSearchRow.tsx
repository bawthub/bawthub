import { Info, MessagesSquare } from "lucide-react";
import { BotChip } from "@/app/chat/BotChip";
import { getPalette, type BotColorMap } from "@/lib/botColorUtils";
import type { BotRecord } from "@/lib/useBots";
import type { SearchResult } from "./SearchProvider";
import { CONTROL } from "./SearchControls";
import ResultTime from "./ResultTime";

export default function SessionSearchRow({ result, selected, rowKey, bot, colors, onSelect, onDetails }: {
  result: SearchResult; selected: boolean; rowKey: string; bot?: BotRecord; colors: BotColorMap;
  onSelect: (result: SearchResult) => void; onDetails: (result: SearchResult) => void;
}) {
  const session = result.session!;
  return <div data-spotlight-key={rowKey} className={`flex items-start gap-1 rounded-lg transition-colors ${selected ? "bg-sky-300/[0.09]" : "hover:bg-white/[0.04]"}`}>
    <button type="button" onClick={() => onSelect(result)} data-result-key={rowKey} aria-current={selected ? "true" : undefined}
      aria-label={`Open conversation: ${result.title}`}
      className="flex min-h-11 min-w-0 flex-1 gap-2 rounded-lg px-2 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-sky-300">
      <MessagesSquare className="mt-0.5 h-4 w-4 shrink-0 text-white/60" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block break-words text-body font-medium leading-5 text-white/90">{result.title}</span>
        <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <BotChip name={bot?.name || session.botId} avatar={bot?.avatar} avatarRender={bot?.avatar_render}
            palette={getPalette(colors, bot?.color)} size="xs" uppercase={false} />
          <span className={`rounded px-1.5 py-0.5 text-caption ${session.status === "active" ? "bg-emerald-300/[0.08] text-emerald-200" : "bg-white/[0.06] text-white/65"}`}>{session.status === "active" ? "Active" : "Archived"}</span>
          <ResultTime value={result.timestamp} titlePrefix="Started" className="text-white/60" />
        </span>
        {result.subtitle && <span className="mt-1.5 block line-clamp-2 break-words text-caption leading-5 text-white/65">{result.subtitle}</span>}
        {!bot && <span className="mt-1 block text-caption text-amber-200">Bot unavailable</span>}
      </span>
    </button>
    <button type="button" onClick={() => onDetails(result)} className={`${CONTROL} mt-1 !px-3`} aria-label={`Session details: ${result.title}`} title="Session details">
      <Info className="h-4 w-4" aria-hidden />
    </button>
  </div>;
}
