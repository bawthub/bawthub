"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Copy, X } from "lucide-react";
import AgentActivityRow from "@/app/chat/AgentActivityRow";
import { normalizeRawToolCalls } from "@/app/chat/normalizeRawToolCalls";
import type { TurnLogDetailResponse } from "@/app/tools/api";
import JsonTree from "@/app/tools/JsonTree";
import { PopupShell } from "@/lib/ui/PopupShell";
import { findMatches } from "./rawViewerSearch";

const MATCH_HIGHLIGHT = "turn-raw-match";
const CURRENT_HIGHLIGHT = "turn-raw-current";
/** Most matches painted at once; the counter still covers every match. */
const PAINT_LIMIT = 2000;

type HighlightRegistry = { set(name: string, h: unknown): void; delete(name: string): void };
const registry = (): HighlightRegistry | null =>
  (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights ?? null;
const HighlightCtor = (): (new (...r: Range[]) => unknown) | null =>
  (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight ?? null;

/**
 * Full-screen reader for one turn log exactly as the detail API returned it.
 * Text mode is one wrapped <pre> text node; search paints every match with the
 * CSS Highlight API and scrolls the current one into view. Tree mode reuses
 * JsonTree collapsed so large turns stay usable.
 */
export default function TurnRawViewer({ detail, title, onClose }: {
  detail: TurnLogDetailResponse; title: string; onClose: () => void;
}) {
  const textRef = useRef<HTMLPreElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const calls = useMemo(() => Array.isArray(detail.tool_calls) ? normalizeRawToolCalls({
    turnId: detail.id, messageId: detail.id, createdAt: detail.created_at,
    model: detail.model, calls: detail.tool_calls,
  }) : [], [detail]);
  const [mode, setMode] = useState<"text" | "tree" | "tools">("text");
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const [copied, setCopied] = useState(false);
  const text = useMemo(() => JSON.stringify(detail, null, 2), [detail]);
  const matches = useMemo(() => findMatches(text, query), [text, query]);

  useEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, []);

  const jumpTo = (index: number) => {
    if (!matches.length) return;
    setMatchIndex(((index % matches.length) + matches.length) % matches.length);
  };

  // Paint matches and bring the current one into view (CSS highlights live outside React).
  useEffect(() => {
    const reg = registry();
    const Highlight = HighlightCtor();
    const node = textRef.current?.firstChild;
    if (!reg || !Highlight || mode !== "text" || !(node instanceof Text) || !matches.length) {
      reg?.delete(MATCH_HIGHLIGHT); reg?.delete(CURRENT_HIGHLIGHT);
      return;
    }
    const range = (start: number) => {
      const r = document.createRange();
      r.setStart(node, start); r.setEnd(node, start + query.length);
      return r;
    };
    const current = Math.min(matchIndex, matches.length - 1);
    reg.set(MATCH_HIGHLIGHT, new Highlight(...matches.slice(0, PAINT_LIMIT).map(range)));
    const target = range(matches[current]!);
    reg.set(CURRENT_HIGHLIGHT, new Highlight(target));
    const box = scrollRef.current;
    if (box) {
      const at = target.getBoundingClientRect().top - box.getBoundingClientRect().top;
      box.scrollTop += at - box.clientHeight / 3;
    }
    return () => { reg.delete(MATCH_HIGHLIGHT); reg.delete(CURRENT_HIGHLIGHT); };
  }, [matches, matchIndex, mode, query.length]);

  const onSearch = (value: string) => {
    setQuery(value);
    setMatchIndex(0);
    if (mode !== "text") setMode("text");
  };

  const copyAll = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      if (textRef.current) window.getSelection()?.selectAllChildren(textRef.current);
    }
  };

  const button = "inline-flex min-h-9 items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 text-caption text-white/80 transition hover:bg-white/[0.08] disabled:opacity-40";

  return (
    <PopupShell
      labelledBy="turn-raw-viewer-title"
      onClose={onClose}
      presentation="fullscreen"
      zClassName="z-[9999]"
      overlayClassName="bg-slate-950"
      panelClassName="bg-slate-950"
      onKeyDown={(event) => {
        if (event.key === "F3" || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "g")) {
          event.preventDefault(); jumpTo(matchIndex + (event.shiftKey ? -1 : 1));
        } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
          event.preventDefault(); searchRef.current?.focus(); searchRef.current?.select();
        }
      }}
    >
    <div
      data-testid="turn-raw-viewer"
      className="flex h-full flex-col pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)]"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-3 py-2">
        <div className={calls.length ? "min-w-0 flex-auto basis-full sm:flex-1" : "min-w-0 flex-1"}>
          <h2 id="turn-raw-viewer-title" className="truncate text-body font-semibold text-white/90">Raw turn log</h2>
          <p className="truncate text-caption text-white/55">{title} · {(text.length / 1024).toFixed(0)} KB</p>
        </div>
        <div className="flex items-center gap-1" role="group" aria-label="View mode">
          {(["text", "tree", "tools"] as const).map((id) => id === "tools" && !calls.length ? null : (
            <button key={id} type="button" aria-pressed={mode === id} onClick={() => setMode(id)}
              className={`${button} ${mode === id ? "border-cyan-300/25 bg-cyan-400/[0.1] text-cyan-100" : ""}`}>
              {id === "text" ? "Text" : id === "tree" ? "Tree" : `Tools (${calls.length})`}
            </button>
          ))}
        </div>
        <button type="button" onClick={() => void copyAll()} className={button}>
          <Copy className="h-3.5 w-3.5" />{copied ? "Copied" : "Copy all"}
        </button>
        <button type="button" onClick={onClose} className={button} aria-label="Close raw view">
          <X className="h-3.5 w-3.5" />Close
        </button>
      </div>

      <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
        <input
          ref={searchRef}
          type="search"
          value={query}
          onChange={(event) => onSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); jumpTo(matchIndex + (event.shiftKey ? -1 : 1)); }
          }}
          placeholder="Search the whole log"
          aria-label="Search the whole log"
          className="min-h-9 min-w-0 flex-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 text-body text-white/90 placeholder:text-white/35 focus:border-cyan-300/40 focus:outline-none"
        />
        <span className="shrink-0 text-caption tabular-nums text-white/55" aria-live="polite">
          {query ? (matches.length ? `${matchIndex + 1} / ${matches.length}` : "No matches") : ""}
        </span>
        <button type="button" disabled={!matches.length} onClick={() => jumpTo(matchIndex - 1)} className={button} aria-label="Previous match">
          <ChevronUp className="h-3.5 w-3.5" />
        </button>
        <button type="button" disabled={!matches.length} onClick={() => jumpTo(matchIndex + 1)} className={button} aria-label="Next match">
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="min-h-0 flex-1">
        {mode === "text" ? (
          <div ref={scrollRef} className="h-full overflow-auto overscroll-contain px-3 py-2">
            <pre
              ref={textRef}
              aria-label="Turn log JSON"
              data-testid="turn-raw-text"
              className="m-0 whitespace-pre-wrap break-words font-mono text-caption leading-[18px] text-slate-200 selection:bg-amber-400/40 selection:text-white"
            >{text}</pre>
          </div>
        ) : mode === "tools" ? (
          <div key="tools" className="h-full overflow-auto overscroll-contain px-3 py-2 [overflow-wrap:anywhere]">
            <AgentActivityRow messageId={detail.id} calls={calls} defaultCollapsed={false} wrapperClassName="m-0" />
          </div>
        ) : (
          <div className="h-full overflow-auto overscroll-contain px-3 py-2">
            <JsonTree value={detail} collapsed={2} showExpandControls />
          </div>
        )}
      </div>
    </div>
    </PopupShell>
  );
}
