"use client";

import { CheckCircle2, CircleSlash2, X } from "lucide-react";
import ToolResultViewer from "@/app/tools/ToolResultViewer";
import { PopupShell } from "@/lib/ui";
import { useBackClosesViewer } from "@/lib/navigationGuard";

type RawResult = {
  success: boolean;
  status: number;
  data: unknown;
  error?: string;
};

interface RawResultFullscreenModalProps {
  method: string;
  path: string;
  result: RawResult;
  toneClassName: string;
  botId?: string;
  onClose: () => void;
}

/**
 * Full-screen viewer for a Raw API response. Gives the JSON/text result the full
 * viewport width — the in-panel viewer is cramped in half a grid column,
 * especially on mobile. Portaled to <body> to escape overflow/z-index contexts.
 */
export default function RawResultFullscreenModal({
  method,
  path,
  result,
  toneClassName,
  botId,
  onClose,
}: RawResultFullscreenModalProps) {
  useBackClosesViewer();
  return (
    <PopupShell onClose={onClose} label="Raw API response"
      overlayClassName="tools-raw-browser bg-black/85 backdrop-blur-xl"
      panelClassName="sm:max-w-none sm:rounded-none sm:border-0" presentation="fullscreen"
      dataAttribute="raw-result">
      <div className="flex shrink-0 items-center gap-2.5 border-b border-white/[0.08] bg-slate-900/95 px-3 py-2.5 sm:px-4">
        <span
          className={`inline-flex min-w-[62px] items-center justify-center rounded-md border px-2 py-1 text-caption font-semibold tracking-[0.16em] ${toneClassName}`}
        >
          {method}
        </span>
        <code className="min-w-0 flex-1 truncate text-label font-semibold text-white/88">{path}</code>
        {result.success ? (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300/80" />
        ) : (
          <CircleSlash2 className="h-4 w-4 shrink-0 text-rose-300/80" />
        )}
        {result.status ? (
          <span className="shrink-0 rounded-full border border-white/10 px-1.5 py-0.5 text-caption text-white/50">
            {result.status}
          </span>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          className="ml-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/40 transition-colors hover:bg-white/[0.08] hover:text-white/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
          aria-label="Close full-screen viewer"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden p-2 sm:p-4">
        <div className="mx-auto flex h-full max-w-6xl flex-col overflow-hidden rounded-xl border border-white/10 bg-slate-950/60">
          <ToolResultViewer
            data={result.data}
            error={result.error}
            success={result.success}
            status={result.status}
            endpoint={path}
            method={method}
            botId={botId}
          />
        </div>
      </div>
    </PopupShell>
  );
}
