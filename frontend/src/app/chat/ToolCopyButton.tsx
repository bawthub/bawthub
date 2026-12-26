import React, { useCallback, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyToClipboard } from "@/lib/clipboard";

/** `text` may be a thunk so large payloads serialize only when copied. */
export default function ToolCopyButton({ text, className }: { text: string | (() => string); className?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = useCallback(async (e: React.MouseEvent<HTMLButtonElement>) => {
    // Copying must never trigger the parent card's expand/collapse handler.
    e.stopPropagation();
    e.preventDefault();
    if (await copyToClipboard(typeof text === "function" ? text() : text)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }
  }, [text]);
  return (
    <button
      type="button"
      onClick={copy}
      className={className ?? "absolute top-1.5 right-1.5 z-10 rounded p-0.5 text-white/75 opacity-0 transition-all hover:bg-white/10 hover:text-white/90 group-hover/block:opacity-100"}
      aria-label={copied ? "Copied" : "Copy"}
    >
      {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
    </button>
  );
}
