"use client";

import { confirmAction } from "@/lib/ui/confirmAction";
import { useState } from "react";
import { ChevronDown, Cpu } from "lucide-react";
import type { LocalVideoGpuStatus, LocalVideoModel } from "../_lib/mediaApi";
import GpuHandoffPanel, { gib, ownerLabel } from "./GpuHandoffPanel";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

interface Action {
  run: () => void;
  pending: boolean;
  error: unknown;
}

interface Props {
  model: LocalVideoModel | undefined;
  modelError: unknown;
  gpu: LocalVideoGpuStatus | undefined;
  gpuError: unknown;
  busy: boolean;
  onRestore: () => void;
  /** Left out for someone who can't change models. */
  install?: Action;
  remove?: Action;
}

/** States where the user has to see the details to act (or know why they can't). */
export function localVideoNeedsAttention(p: Pick<Props, "model" | "modelError" | "gpu" | "gpuError">): boolean {
  if (p.modelError || p.gpuError || !p.model) return true;
  if (!p.model.installed || p.model.installing || !p.model.worker_ready || p.model.error) return true;
  return p.gpu?.phase === "transitioning" || p.gpu?.phase === "draining" || p.gpu?.phase === "recovery_required"
    || (p.gpu?.owner === "voice" && (p.gpu.active_video_jobs ?? 0) > 0);
}

function summary({ model, gpu }: Pick<Props, "model" | "gpu">): string {
  if (!model) return "Checking model storage…";
  if (!model.installed) return model.installing ? "Downloading weights" : "Weights not installed";
  if (!gpu) return "Checking GPU…";
  const free = gpu.gpu.ready && gpu.gpu.free_mib != null ? ` · ${gib(gpu.gpu.free_mib)} free` : "";
  return `${ownerLabel(gpu)}${free}`;
}

/**
 * Wan 2.2 storage + GPU ownership, docked above the composer. Collapsed to one
 * line while everything is healthy; stays open while something needs action.
 */
export default function LocalVideoPanel(props: Props) {
  const { model, modelError, gpu, gpuError, busy, onRestore, install, remove } = props;
  const [open, setOpen] = useState(false);
  const attention = localVideoNeedsAttention(props);
  const expanded = open || attention;

  return (
    <section className="rounded-xl border border-white/10 bg-white/[0.04] text-body text-white/80" aria-label="Local video (Wan 2.2)">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        disabled={attention}
        aria-expanded={expanded}
        className="flex min-h-11 w-full items-center gap-2 px-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:cursor-default"
      >
        <Cpu className="h-4 w-4 shrink-0 text-cyan-200/70" aria-hidden />
        <span className="font-medium text-white/90">Wan 2.2 5B</span>
        <span className="min-w-0 flex-1 truncate text-white/60">{summary({ model, gpu })}</span>
        {!attention && (
          <ChevronDown className={`h-4 w-4 shrink-0 text-white/50 transition ${expanded ? "rotate-180" : ""}`} aria-hidden />
        )}
      </button>

      {expanded && (
        <div className="border-t border-white/10 px-3 pb-3 pt-2">
          {modelError ? (
            <p className="text-red-200" role="alert">Model inventory unavailable; the GPU bridge may need an update.</p>
          ) : model ? (
            <>
              <p>
                {model.installed ? "Installed" : model.installing ? "Downloading" : "Not installed"}
                {model.active ? " · Generating" : " · Idle"} · {(model.size_bytes / 1e9).toFixed(1)} GB on disk
                {!model.installed ? ` · about ${(model.expected_download_bytes / 1e9).toFixed(0)} GB download` : ""}
              </p>
              <p className="mt-1 break-all text-caption text-white/45">{model.cache_path}</p>
              <div className="mt-3 border-t border-white/10 pt-3" aria-label="GPU handoff status">
                <p className="font-medium text-white/90">GPU</p>
                <GpuHandoffPanel status={gpu} error={gpuError} busy={busy} onRestore={onRestore} />
              </div>
              {!model.worker_ready && <p className="mt-1 text-amber-200" role="status">GPU video worker needs installation before weights can be downloaded.</p>}
              {model.error && <p className="mt-1 text-red-200" role="alert">{model.error}</p>}
              {(install?.error || remove?.error) ? (
                <p className="mt-1 text-red-200" role="alert">{errorText(install?.error || remove?.error)}</p>
              ) : null}
              <div className="mt-2 flex flex-wrap gap-2 empty:hidden">
                {install && !model.installed && !model.installing && (
                  <button type="button" onClick={install.run} disabled={install.pending || !model.worker_ready}
                    className="min-h-11 rounded-lg border border-cyan-300/40 px-3 text-cyan-100 focus-visible:ring-2 focus-visible:ring-cyan-300 disabled:opacity-40">
                    {model.size_bytes ? "Resume download" : "Install model"}
                  </button>
                )}
                {remove && !model.installing && model.size_bytes > 0 && (
                  <button type="button" onClick={async () => {
                    if (await confirmAction({
                      title: "Delete the Wan 2.2 checkpoint?",
                      description: "It is removed from the shared model cache. Generated videos are kept.",
                      confirmLabel: "Delete weights",
                    })) remove.run();
                  }}
                    disabled={model.active || remove.pending}
                    className="min-h-11 rounded-lg border border-red-300/30 px-3 text-red-200 focus-visible:ring-2 focus-visible:ring-red-300 disabled:opacity-40">
                    Delete weights
                  </button>
                )}
              </div>
            </>
          ) : <p className="text-white/50">Checking model storage…</p>}
        </div>
      )}
    </section>
  );
}
