"use client";

export default function FullScreenLoader({
  modelLoaded,
  error = null,
  onRetry,
}: {
  modelLoaded: boolean;
  error?: string | null;
  onRetry?: () => void;
}) {
  if (modelLoaded) return null;
  return (
    <div className="absolute inset-0 z-50 flex flex-col items-center justify-center app-page-background">
      {error ? (
        <div role="alert" className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
          <span className="text-body text-cyan-100">{error}</span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="min-h-11 rounded-md border border-cyan-400/40 px-4 text-body text-cyan-200 hover:bg-cyan-400/10"
            >
              Retry
            </button>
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
