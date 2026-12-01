"use client";

/**
 * Deep-link landing curtain.
 * Covers the chat surface from the moment a `?message=` URL is detected
 * until MessageList signals that the anchor row is in the viewport (or the
 * 4-second safety timeout fires). Hides the settle cascade: around-fetch
 * latency, virtualizer measureElement updates, scroll-to-index retries,
 * tool-card heights settling.  The user sees a single uniform splash →
 * finished chat positioned on the matched message, never the in-between
 * states.  JSX moved verbatim from ChatUI.tsx (TASK-193 phase 7).
 */
export default function AnchorLandingCurtain({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <div
      aria-busy="true"
      aria-label="Loading message"
      className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#0f172a]/95 backdrop-blur-sm"
    >
      <div
        className="h-6 w-6 rounded-full border-2 border-white/15"
        style={{
          borderTopColor: "rgba(255,255,255,0.55)",
          animation: "splash-spin 0.8s linear infinite",
        }}
        aria-hidden
      />
      <div className="text-caption uppercase tracking-[0.18em] text-white/45">
        Loading message…
      </div>
    </div>
  );
}
