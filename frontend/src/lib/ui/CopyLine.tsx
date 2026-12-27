import clsx from "clsx";
import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { copyToClipboard } from "@/lib/clipboard";

/** A command or address with its Copy button. */
export function CopyLine({ command, label = "Copy command", large = false }: { command: string; label?: string; large?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 rounded-lg border border-white/10 bg-black/30 p-2">
      <code className={clsx("min-w-0 flex-1 font-mono [overflow-wrap:anywhere]", large ? "text-body font-semibold text-white" : "text-caption text-white/80")}>{command}</code>
      <button
        type="button"
        aria-label={label}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-white/60 hover:bg-white/10 hover:text-white"
        onClick={() => {
          void copyToClipboard(command).then((ok) => {
            if (!ok) return;
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
      >
        {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
      </button>
    </div>
  );
}
