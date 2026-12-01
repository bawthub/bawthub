import React from "react";

/**
 * Keep both ends of a single-line string at the available container width.
 * The leading half owns the ellipsis; the trailing half clips from the left.
 * No measurements, observers, path-layout assumptions or bidi direction tricks.
 * Text stays intact when it fits, and title always contains the full value.
 */
export function MiddleEllipsis({ text, className = "" }: { text: string; className?: string }) {
  const characters = Array.from(text);
  const middle = Math.ceil(characters.length / 2);
  return (
    <span data-middle-ellipsis title={text} className={`inline-flex min-w-0 overflow-hidden whitespace-nowrap ${className}`}>
      <span data-middle-start className="min-w-0 truncate">{characters.slice(0, middle).join("")}</span>
      <span data-middle-end className="flex min-w-0 max-w-[50%] shrink-0 justify-end overflow-hidden">
        <span className="shrink-0">{characters.slice(middle).join("")}</span>
      </span>
    </span>
  );
}
