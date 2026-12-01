"use client";

import { useState } from "react";
import HighlightedCode, { MAX_HIGHLIGHT_CHARS } from "@/app/chat/HighlightedCode";

const LINE_BATCH = 1000;

/** Render in explicit batches so a newline-heavy 1 MB file cannot freeze the page. */
export default function FullFileText({ text, path, wrap }: { text: string; path: string; wrap: boolean }) {
  const [shown, setShown] = useState(LINE_BATCH);
  if (!text.length) return <p className="p-6 text-body text-white/60">Empty file (0 bytes).</p>;
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  const highlightPath = text.length <= MAX_HIGHLIGHT_CHARS ? path : undefined;
  return (
    <>
      {!highlightPath && <p className="px-3 py-2 text-caption text-white/60">Syntax highlighting disabled for large files.</p>}
      <ol className="min-w-0 py-3 font-mono text-reading leading-6" aria-label="File contents">
        {lines.slice(0, shown).map((line, index) => (
          <li key={index} className="flex min-w-0 items-start">
            <span aria-hidden className="sticky left-0 mr-3 w-14 shrink-0 select-none bg-slate-950 pr-2 text-right tabular-nums text-white/35">{index + 1}</span>
            <span className={`min-w-0 flex-1 pr-4 ${wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre"}`}>
              <HighlightedCode code={line} filePath={highlightPath} />
            </span>
          </li>
        ))}
      </ol>
      {shown < lines.length && (
        <button type="button" onClick={() => setShown((n) => n + LINE_BATCH)}
          className="min-h-11 w-full border-t border-white/10 px-3 py-3 text-body text-sky-200 hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-sky-400">
          Showing {shown.toLocaleString()} of {lines.length.toLocaleString()} lines — show next {LINE_BATCH.toLocaleString()}
        </button>
      )}
    </>
  );
}
