"use client";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Copy, X } from "lucide-react";
import AgentActivityRow from "@/app/chat/AgentActivityRow";
import { ChatPaneBotContext } from "@/app/chat/chatPaneBot";
import { normalizeRawToolCalls } from "@/app/chat/normalizeRawToolCalls";
import type { TurnLogDetailResponse } from "@/app/tools/api";
import JsonTree from "@/app/tools/JsonTree";
import { PopupShell } from "@/lib/ui/PopupShell";
import { useBackClosesViewer } from "@/lib/navigationGuard";
import { findMatches, matchAncestorPaths, pathKey } from "./rawViewerSearch";
import { copyToClipboard } from "@/lib/clipboard";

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
 * JsonTree collapsed so large turns stay usable; it is the default view, with
 * open-level buttons (TASK-3608). Search works in both: in Tree it opens the
 * path to every match and paints the matches in the rendered tree.
 */
export default function TurnRawViewer({ detail, title, onClose }: {
  detail: TurnLogDetailResponse; title: string; onClose: () => void;
}) {
  useBackClosesViewer();
  const textRef = useRef<HTMLPreElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const calls = useMemo(() => Array.isArray(detail.tool_calls) ? normalizeRawToolCalls({
    turnId: detail.id, messageId: detail.id, createdAt: detail.created_at,
    model: detail.model, calls: detail.tool_calls,
  }) : [], [detail]);
  const [mode, setMode] = useState<"text" | "tree" | "tools">("tree");
  /** Tree depth shown open; false = everything (TASK-3608). */
  const [depth, setDepth] = useState<number | false>(2);
  const [query, setQuery] = useState("");
  const [matchIndex, setMatchIndex] = useState(0);
  const [copied, setCopied] = useState(false);
  const text = useMemo(() => JSON.stringify(detail, null, 2), [detail]);
  const matches = useMemo(() => findMatches(text, query), [text, query]);
  const treeRef = useRef<HTMLDivElement>(null);
  const treeRanges = useRef<Range[]>([]);
  const [treeCount, setTreeCount] = useState(0);
  const treeQuery = useDeferredValue(mode === "tree" ? query : "");
  const openPaths = useMemo(() => matchAncestorPaths(detail, treeQuery), [detail, treeQuery]);
  const expandNode = useCallback((_collapsed: boolean, { keys, level }: { keys: (string | number)[]; level: number }) =>
    openPaths.has(pathKey(keys)) || depth === false || level <= depth, [openPaths, depth]);
  const matchCount = mode === "tree" ? treeCount : matches.length;

  useEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, []);

  const jumpTo = (index: number) => {
    if (!matchCount) return;
    setMatchIndex(((index % matchCount) + matchCount) % matchCount);
  };

  // Tree mode: find the query in the rendered tree's text after each remount.
  useEffect(() => {
    const root = treeRef.current;
    const needle = treeQuery.toLowerCase();
    const ranges: Range[] = [];
    if (mode === "tree" && root && needle) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node && ranges.length < 5000; node = walker.nextNode()) {
        const value = (node.nodeValue ?? "").toLowerCase();
        for (let at = value.indexOf(needle); at !== -1; at = value.indexOf(needle, at + needle.length)) {
          const r = document.createRange();
          r.setStart(node, at); r.setEnd(node, at + needle.length);
          ranges.push(r);
        }
      }
    }
    treeRanges.current = ranges;
    const frame = requestAnimationFrame(() => setTreeCount(ranges.length));
    return () => cancelAnimationFrame(frame);
  }, [mode, treeQuery, depth]);

  // Paint matches and bring the current one into view (CSS highlights live outside React).
  useEffect(() => {
    const reg = registry();
    const Highlight = HighlightCtor();
    const node = textRef.current?.firstChild;
    let all: Range[] = [];
    if (mode === "text" && node instanceof Text) {
      all = matches.slice(0, PAINT_LIMIT).map((start) => {
        const r = document.createRange();
        r.setStart(node, start); r.setEnd(node, start + query.length);
        return r;
      });
    } else if (mode === "tree") {
      all = treeRanges.current.slice(0, PAINT_LIMIT);
    }
    if (!reg || !Highlight || !all.length) {
      reg?.delete(MATCH_HIGHLIGHT); reg?.delete(CURRENT_HIGHLIGHT);
      return;
    }
    const current = Math.min(matchIndex, all.length - 1);
    reg.set(MATCH_HIGHLIGHT, new Highlight(...all));
    const target = all[current]!;
    reg.set(CURRENT_HIGHLIGHT, new Highlight(target));
    const box = scrollRef.current;
    if (box) {
      const at = target.getBoundingClientRect().top - box.getBoundingClientRect().top;
      box.scrollTop += at - box.clientHeight / 3;
    }
    return () => { reg.delete(MATCH_HIGHLIGHT); reg.delete(CURRENT_HIGHLIGHT); };
  }, [matches, matchIndex, mode, query.length, treeCount]);

  const onSearch = (value: string) => {
    setQuery(value);
    setMatchIndex(0);
  };

  const copyAll = async () => {
    if (await copyToClipboard(text)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } else {
      if (textRef.current) window.getSelection()?.selectAllChildren(textRef.current);
    }
  };

  const button = "inline-flex min-h-9 items-center gap-1 rounded-lg border btn-raised px-2.5 text-caption transition disabled:opacity-40";
  // Pick-one switches stay flat so the picked one stands out.
  const toggle = "inline-flex min-h-9 items-center gap-1 rounded-lg border border-white/12 bg-white/[0.04] px-2.5 text-caption text-white/80 transition hover:bg-white/[0.08] disabled:opacity-40";

  return (
    <PopupShell
      labelledBy="turn-raw-viewer-title"
      onClose={onClose}
      presentation="fullscreen"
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
              className={`${toggle} ${mode === id ? "border-cyan-300/25 bg-cyan-400/[0.1] text-cyan-100" : ""}`}>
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
          {query ? (matchCount ? `${matchIndex + 1} / ${matchCount}` : "No matches") : ""}
        </span>
        <button type="button" disabled={!matchCount} onClick={() => jumpTo(matchIndex - 1)} className={button} aria-label="Previous match">
          <ChevronUp className="h-3.5 w-3.5" />
        </button>
        <button type="button" disabled={!matchCount} onClick={() => jumpTo(matchIndex + 1)} className={button} aria-label="Next match">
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
            <ChatPaneBotContext.Provider value={detail.bot_id ?? null}>
              <AgentActivityRow messageId={detail.id} calls={calls} defaultCollapsed={false} wrapperClassName="m-0" />
            </ChatPaneBotContext.Provider>
          </div>
        ) : (
          <div ref={scrollRef} className="h-full overflow-auto overscroll-contain px-3 py-2">
            <div className="mb-2 flex flex-wrap items-center gap-1" role="group" aria-label="Open levels">
              <span className="mr-1 text-caption text-white/55">Open levels</span>
              {([1, 2, 3, 4, 5, false] as const).map((level) => (
                <button key={String(level)} type="button" aria-pressed={depth === level} onClick={() => setDepth(level)}
                  className={`${toggle} min-w-9 justify-center ${depth === level ? "border-cyan-300/25 bg-cyan-400/[0.1] text-cyan-100" : ""}`}>
                  {level === false ? "All" : level}
                </button>
              ))}
            </div>
            <div ref={treeRef}><JsonTree
              key={`${depth}|${treeQuery}`}
              value={detail}
              // The library applies shouldExpandNodeInitially only when collapsed is false.
              collapsed={treeQuery ? false : depth}
              shortenTextAfterLength={treeQuery ? 0 : undefined}
              shouldExpandNodeInitially={treeQuery ? expandNode : undefined}
            /></div>
          </div>
        )}
      </div>
    </div>
    </PopupShell>
  );
}
