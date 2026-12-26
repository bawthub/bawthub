"use client";

import { useDesktopFrame } from "@/lib/desktopMode";

export default function FullScreenLoader({
  modelLoaded,
  error = null,
  onRetry,
  otherModels = [],
  onPickModel,
}: {
  modelLoaded: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** Avatars to offer instead when this one can't be shown. */
  otherModels?: { name: string; path: string }[];
  onPickModel?: (path: string) => void;
}) {
  useDesktopFrame(Boolean(error));
  // A model can finish loading into a view that has already stopped drawing.
  if (modelLoaded && !error) return null;
  return (
    // The page runs behind the top bars, so a long list has to scroll below them.
    <div
      className="absolute inset-0 z-50 flex flex-col items-center justify-center pb-[env(safe-area-inset-bottom)] app-page-background"
      style={{ paddingTop: "calc(var(--app-nav-cover, var(--app-nav-height, 56px)) + var(--event-row-offset, 0px) + var(--ops-strip-offset, 0px))" }}
    >
      {error ? (
        <div role="alert" className="flex max-h-full w-full max-w-sm flex-col items-center gap-3 overflow-y-auto px-6 py-6 text-center">
          <span className="w-full text-body text-cyan-100 [overflow-wrap:anywhere]">{error}</span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="min-h-11 rounded-md border border-cyan-400/40 px-4 text-body text-cyan-200 hover:bg-cyan-400/10"
            >
              Try again
            </button>
          )}
          {onPickModel && otherModels.length > 0 && (
            <div className="mt-3 flex w-full flex-col gap-2">
              <span className="text-caption text-white/60">Or choose another avatar</span>
              {otherModels.map((m) => (
                <button
                  key={m.path}
                  type="button"
                  onClick={() => onPickModel(m.path)}
                  className="min-h-11 w-full whitespace-normal rounded-md border border-white/10 px-4 py-2 text-body [overflow-wrap:anywhere] text-white/80 hover:border-white/30"
                >
                  {m.name}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-col items-center gap-4">
          <div className="h-10 w-10 rounded-full border-2 border-cyan-400/30 border-t-cyan-400 animate-spin" />
          <span className="text-body font-mono text-cyan-300">Loading model…</span>
        </div>
      )}
    </div>
  );
}
