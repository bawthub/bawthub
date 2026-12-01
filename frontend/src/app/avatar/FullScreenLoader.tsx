"use client";

export default function FullScreenLoader({ modelLoaded }: { modelLoaded: boolean }) {
  if (modelLoaded) return null;
  return (
    <div className="absolute inset-0 z-50 flex flex-col items-center justify-center app-page-background">
      <div className="flex flex-col items-center gap-4">
        <div className="h-10 w-10 rounded-full border-2 border-cyan-400/30 border-t-cyan-400 animate-spin" />
        <span className="text-body font-mono text-cyan-300">Loading model…</span>
      </div>
    </div>
  );
}
