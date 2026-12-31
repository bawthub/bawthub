"use client";

import { Copy, Play, Repeat2, Trash2 } from "lucide-react";
import { mediaApi, type MediaGeneration } from "../_lib/mediaApi";
import GenerationStatus from "./GenerationStatus";

/** CSS aspect-ratio from the real output size, else the requested "W:H", else square. */
export function mediaAspect(gen: Pick<MediaGeneration, "outputs" | "aspect_ratio">): string {
  const out = gen.outputs[0];
  if (out?.width && out?.height) return `${out.width} / ${out.height}`;
  const [w, h] = gen.aspect_ratio?.split(":") ?? [];
  return w?.trim() && h?.trim() ? `${w.trim()} / ${h.trim()}` : "1 / 1";
}

export function providerLabel(provider: string): string {
  if (provider === "openai") return "OpenAI";
  if (provider === "local-video") return "Local (Wan)";
  return "Grok";
}

/** What deleting does: a picture made in chat only leaves this page. */
export function deleteLabel(gen: Pick<MediaGeneration, "made_in_chat">): string {
  return gen.made_in_chat ? "Remove from this page" : "Delete";
}

interface Props {
  gen: MediaGeneration;
  fallbackDuration: number;
  confirmingDelete: boolean;
  onOpen: () => void;
  onUsePrompt: () => void;
  onAskDelete: () => void;
  onConfirmDelete: () => void;
  onCancelDelete: () => void;
  /** Label of the other image provider, when a re-run is possible. */
  alternateLabel?: string;
  onRerun: () => void;
  rerunDisabled: boolean;
  rerunning: boolean;
}

const ICON_BUTTON =
  "flex h-11 w-10 shrink-0 items-center justify-center rounded-full text-white/60 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70 disabled:cursor-not-allowed disabled:opacity-40";

/**
 * One gallery tile. The media box reserves its aspect ratio up front and holds
 * only the play glyph and duration; prompt, provenance and actions sit in a
 * caption strip below, so nothing overlaps however short the tile is.
 */
export default function GenerationCard(p: Props) {
  const { gen } = p;
  const isVideo = gen.media_type === "video";
  const isFailed = gen.status === "failed";
  const isDone = gen.status === "completed" && gen.outputs.length > 0;

  return (
    <div className="group relative flex w-full flex-col overflow-hidden rounded-2xl border border-white/12 bg-white/[0.03] shadow-[0_18px_44px_-32px_rgba(14,116,144,0.7)] transition hover:border-white/30">
      {/* The minimum height keeps the labels whole on a very flat picture. */}
      <div className="relative min-h-16 w-full overflow-hidden bg-black/50" style={{ aspectRatio: mediaAspect(gen) }}>
        {isDone ? (
          <button type="button" onClick={p.onOpen} title={gen.prompt}
            aria-label={`Open ${isVideo ? "video" : "image"}: ${gen.prompt}`}
            className="absolute inset-0 block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-300/70">
            <img
              src={mediaApi.thumbnailUrl(gen.id)}
              alt=""
              loading="lazy"
              // A missing poster leaves the dark, correctly sized tile instead of a broken-image glyph.
              onError={(event) => { event.currentTarget.style.visibility = "hidden"; }}
              className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]"
            />
            {isVideo && (
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/25 bg-black/45 backdrop-blur transition group-hover:bg-black/60">
                  <Play className="h-5 w-5 translate-x-0.5 text-white" />
                </span>
              </span>
            )}
          </button>
        ) : isFailed ? (
          <div className="flex h-full items-center justify-center overflow-y-auto p-3 text-center text-caption text-red-200/90">
            {gen.error || "Generation failed"}
          </div>
        ) : (
          <GenerationStatus progress={gen.progress} status={gen.status as "pending" | "processing"} />
        )}
        {isDone && <span className="pointer-events-none absolute bottom-2 left-2 max-w-[calc(100%-1rem)] truncate rounded bg-black/65 px-1.5 py-0.5 text-caption font-medium text-cyan-100/85"
          title={`${providerLabel(gen.provider)} · ${gen.model}`}>
          {providerLabel(gen.provider)}<span className="hidden sm:inline"> · {gen.model}</span>
        </span>}
        {isVideo && isDone && (
          <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-caption text-white/85">
            {gen.duration ?? p.fallbackDuration}s
          </span>
        )}
      </div>

      <div className="px-2.5 pt-2">
        <p className="line-clamp-2 text-caption leading-snug text-white/85" title={gen.prompt}>{gen.prompt}</p>
      </div>
      <div className="flex min-h-11 items-center justify-end px-0.5">
        {p.confirmingDelete ? (
          <div className="flex min-w-0 items-center">
            <button type="button" onClick={p.onConfirmDelete}
              className="min-h-11 min-w-0 rounded-full px-2 text-caption leading-tight font-medium text-red-300 hover:text-red-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300/70">
              {deleteLabel(gen)}
            </button>
            <button type="button" onClick={p.onCancelDelete}
              className="min-h-11 shrink-0 rounded-full px-2 text-caption text-white/55 hover:text-white/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/70">
              Cancel
            </button>
          </div>
        ) : (
          // Always visible on touch; hover/focus-reveal on desktop.
          <div className="flex shrink-0 items-center transition sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
            {gen.prompt && (
              <button type="button" onClick={p.onUsePrompt} className={ICON_BUTTON}
                title="Copy prompt to composer" aria-label="Copy prompt to composer">
                <Copy className="h-4 w-4" />
              </button>
            )}
            {!isVideo && isDone && p.alternateLabel && (
              <button type="button" onClick={p.onRerun} disabled={p.rerunDisabled} className={`${ICON_BUTTON} text-cyan-100`}
                title={`Run with ${p.alternateLabel}`} aria-label={`Run with ${p.alternateLabel}`}>
                <Repeat2 className={`h-4 w-4 ${p.rerunning ? "animate-pulse" : ""}`} />
              </button>
            )}
            {gen.can_delete !== false && (
              <button type="button" onClick={p.onAskDelete} className={`${ICON_BUTTON} hover:bg-red-500/30`}
                title={deleteLabel(gen)} aria-label={deleteLabel(gen)}>
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
