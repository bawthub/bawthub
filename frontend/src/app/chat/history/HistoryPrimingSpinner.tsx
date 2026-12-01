"use client";

/**
 * Centered spinner shown while initial history loads (the messages area is
 * invisible until primed).  JSX moved verbatim from ChatUI.tsx
 * (TASK-193 phase 7).
 */
export default function HistoryPrimingSpinner({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center pointer-events-none">
      <div className="flex items-center gap-2 text-white/40 text-body">
        <span className="h-4 w-4 rounded-full border-2 border-white/20 border-t-white/60 animate-spin" />
      </div>
    </div>
  );
}
