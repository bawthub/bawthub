/**
 * The message itself (TASK-2435): a little character drawn as inline SVG so it
 * stays crisp at any zoom. The paper plane faces right and is mirrored for
 * leftward flights.
 */
import type { TossPlan } from "./campusToss";

/** Fills its .campus-toss box (campus.css), which keeps a readable size when zoomed out. */
export function TossSprite({ style, accent, taskNote = false }: { style: TossPlan["style"]; accent: string; taskNote?: boolean }) {
  if (taskNote) {
    return (
      <svg viewBox="-20 -20 40 40" width="100%" height="100%" aria-hidden>
        <path d="M-12 -13H13V7L6 14H-12Z" fill={accent} stroke="#664421" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M6 14V7H13" fill="#e7b55d" stroke="#664421" strokeWidth="1.2" strokeLinejoin="round" />
        <path d="M-7 -4H7M-7 1H5M-7 6H1" stroke="#745327" strokeWidth="1.4" strokeLinecap="round" />
        <circle cy="-11" r="2.4" fill="#ab382a" />
      </svg>
    );
  }
  if (style === "plane") {
    return (
      <svg viewBox="-20 -20 40 40" width="100%" height="100%" aria-hidden>
        {/* body: two folded wings and a keel */}
        <path d="M17 -1 L-15 -12 L-6 0 Z" fill="#ffffff" stroke="#1e1b2e" strokeWidth="1.4" strokeLinejoin="round" />
        <path d="M17 -1 L-6 0 L-11 9 Z" fill="#fbcfe8" stroke="#1e1b2e" strokeWidth="1.4" strokeLinejoin="round" />
        <path d="M17 -1 L-6 0 L-3 4 Z" fill="#f9a8d4" stroke="#1e1b2e" strokeWidth="1.2" strokeLinejoin="round" />
        {/* face */}
        <circle cx="4.5" cy="-4.2" r="1.25" fill="#1e1b2e" />
        <circle cx="9" cy="-3" r="1.25" fill="#1e1b2e" />
        <ellipse cx="2.5" cy="-1.6" rx="1.8" ry="1" fill="#fb7185" opacity="0.7" />
        <path d="M6 -1.6 Q6.9 -0.6 7.8 -1.4" fill="none" stroke="#1e1b2e" strokeWidth="0.9" strokeLinecap="round" />
        <circle cx="-9" cy="-6" r="1.6" fill={accent} />
      </svg>
    );
  }
  // Reduced motion: a plain envelope that fades.
  return (
    <svg viewBox="-20 -20 40 40" width="100%" height="100%" aria-hidden>
      <rect x="-11" y="-7" width="22" height="15" rx="2.5" fill="#fff7ed" stroke="#1e1b2e" strokeWidth="1.4" />
      <path d="M-11 -6 L0 2 L11 -6" fill="none" stroke="#1e1b2e" strokeWidth="1.2" />
      <circle cx="0" cy="3.5" r="2" fill={accent} />
    </svg>
  );
}
