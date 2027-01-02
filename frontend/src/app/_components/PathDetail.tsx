"use client";

import { useEffect, useState, type MouseEvent } from "react";
import { Check, Copy } from "lucide-react";
import { copyToClipboard } from "@/lib/clipboard";

// The one way to show a file path in the UI: FILENAME-PRIORITY truncation plus
// an optional copy button. Shared by chat's tool stream (ClaudeToolCallCard,
// AgentActivityRow) and the repos diff document headers. Always a single line;
// callers size it (e.g. `min-w-0 flex-1`) and set font/colour via className.
//
// Keep this component measurement-free. A former ResizeObserver swapped the
// rendered string between full and truncated forms: the truncated form fit, so
// it restored the full form, which overflowed and got truncated again. Tiny
// hover-driven width changes could therefore sustain a React commit/layout loop.
// Splitting at the last path separator gives CSS one shrinkable directory span
// and one filename span, preserving the useful tail without DOM reads.
//
// TASK-4879: a directory squeezed to a letter or two reads as part of the name
// ("/‥CartSummary.tsx"). With less than about 6ch for it, the filename wraps to
// a second line, and the one-line box, filled from the bottom, shows that alone.
// The half ch of slack keeps a path that fits exactly from wrapping on rounding.

export function PathDetail({
  path,
  suffix,
  className = "",
  copyable = true,
  copyValue,
  title,
  copyClassName = "",
  wrap = false,
}: {
  path: string;
  /** Extra classes for the copy button, e.g. to drop it on a narrow card. */
  copyClassName?: string;
  /** Show the whole path over as many lines as it needs instead of truncating. */
  wrap?: boolean;
  /** Display-only tail (e.g. a line range); never copied. */
  suffix?: string;
  className?: string;
  /** Render the copy button. Pass false when the path sits inside a <button>
   *  (buttons cannot nest). */
  copyable?: boolean;
  /** Text to copy; defaults to `path`. */
  copyValue?: string;
  /** Hover text; defaults to the displayed path (e.g. full path behind a basename). */
  title?: string;
}) {
  const full = path + (suffix ?? "");
  const separatorIndex = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const directory = separatorIndex < 0 ? "" : path.slice(0, separatorIndex + 1);
  const filename = path.slice(separatorIndex + 1) + (suffix ?? "");

  if (wrap) return (
    <span className={`group/path min-w-0 max-w-full break-all ${className}`} title={title}>
      {full}
      {copyable && path && <CopyPathButton text={copyValue ?? path} className={`align-middle ${copyClassName}`} />}
    </span>
  );

  return (
    <span className={`group/path inline-flex min-w-0 max-w-full items-center overflow-hidden whitespace-nowrap ${className}`}>
      <span className="flex h-[1lh] min-w-0 flex-wrap content-end overflow-hidden" title={title ?? full}>
        {directory && <span className="min-w-0 max-w-max shrink grow truncate" style={{ flexBasis: `${Math.min(directory.length, 6) - 0.5}ch` }}>{directory}</span>}
        <span className="min-w-0 max-w-full truncate">{filename}</span>
      </span>
      {copyable && path && <CopyPathButton text={copyValue ?? path} className={copyClassName} />}
    </span>
  );
}

/**
 * Sized in em so it tracks whatever font size the path uses. Hidden until the
 * path is hovered or the button is keyboard-focused on pointer devices; always
 * shown on touch screens, which have no hover.
 */
export function CopyPathButton({ text, className = "" }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const onClick = async (event: MouseEvent) => {
    // Paths often sit in clickable rows/headers (expand, select) — copy only.
    event.stopPropagation();
    if (await copyToClipboard(text)) setCopied(true);
  };

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={copied ? "Path copied" : `Copy path ${text}`}
      title={copied ? "Copied" : "Copy full path"}
      className={`-my-[0.3em] ml-[0.35em] inline-flex h-[1.6em] w-[1.6em] shrink-0 items-center justify-center rounded transition-[opacity,background-color,color] duration-150 hover:bg-white/10 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 motion-reduce:transition-none [@media(hover:none)]:opacity-100 ${
        copied ? "text-emerald-300 opacity-100" : "text-white/55 opacity-0 hover:text-white group-hover/path:opacity-100"
      } ${className}`}
    >
      {copied ? <Check aria-hidden className="h-[1.1em] w-[1.1em]" /> : <Copy aria-hidden className="h-[1.1em] w-[1.1em]" />}
    </button>
  );
}
