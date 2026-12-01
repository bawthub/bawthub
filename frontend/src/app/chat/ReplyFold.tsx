import { createContext, useContext } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { stripMarkdownAndCode } from "@/lib/ttsText";

export type ReplyFoldState = {
  collapsed: boolean;
  toggle: () => void;
};

type ReplyFoldControls = ReplyFoldState & { scrollKey?: string; scrollAlias?: string };

export const ReplyFoldContext = createContext<ReplyFoldControls | null>(null);

export function ReplyFoldButton({ compact = false }: { compact?: boolean }) {
  const fold = useContext(ReplyFoldContext);
  if (!fold) return null;
  const label = fold.collapsed ? "Expand reply text" : "Collapse reply text";
  const Icon = fold.collapsed ? ChevronDown : ChevronUp;
  return (
    <button type="button" aria-expanded={!fold.collapsed} aria-label={label} title={label}
      data-reply-fold-button="" data-scroll-anchor={fold.scrollKey} data-scroll-anchor-alias={fold.scrollAlias}
      onClick={fold.toggle}
      className={`inline-flex size-11 shrink-0 items-center justify-center rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-300 ${
        compact ? "relative z-10 -my-3.5 text-white/30 hover:text-white/70" : "text-white/65 hover:bg-white/10 hover:text-white"
      }`}>
      <Icon size={compact ? 12 : 16} aria-hidden="true" />
    </button>
  );
}

export function ReplyFoldPreview({ text, expand }: { text: string; expand: () => void }) {
  // Bound the work on long streaming replies; React renders the lookahead as text only.
  const preview = stripMarkdownAndCode(text.slice(0, 512));
  return (
    <button type="button" aria-expanded={false} data-reply-fold-preview="" onClick={expand}
      className="block min-h-11 w-full min-w-0 rounded text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300">
      <span className="sr-only">Expand reply text: </span>
      <span className="line-clamp-2 [overflow-wrap:anywhere] [mask-image:linear-gradient(to_bottom,black_1lh,transparent_2lh)]">{preview || "Reply text"}</span>
    </button>
  );
}
