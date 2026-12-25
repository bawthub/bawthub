import { ChevronDown, Moon } from "lucide-react";
import { formatMessageTimestamp } from "../chatTimestamps";
import { toggleDream, useDreams, type Dream } from "./dreams";

/** The closed line where a dream happened. Its text shows only once clicked. */
export function DreamLine({ dream }: { dream: Dream }) {
  const open = useDreams((s) => !!s.open[dream.id]);
  return (
    <div data-dream={dream.id} className="mb-2 min-w-0 text-caption text-slate-300">
      <div className="flex w-full min-w-0 items-center gap-3">
        <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-white/10" />
        <button type="button" aria-expanded={open} onClick={() => toggleDream(dream.id)}
          className="inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded-lg px-2 transition-colors hover:text-white active:text-white">
          <Moon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          <span>Had a dream</span>
          <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
        <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-white/10" />
      </div>
      {open && (
        <div className="mx-auto mt-1 max-w-2xl rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-body text-white/80">
          <p className="mb-1 text-caption text-white/55">Dreamed {formatMessageTimestamp(dream.at)?.withDay}</p>
          <p className="whitespace-pre-wrap break-words">{dream.content}</p>
        </div>
      )}
    </div>
  );
}
