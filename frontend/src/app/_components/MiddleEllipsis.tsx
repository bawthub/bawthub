import React from "react";

/**
 * Keep both ends of a single-line string at the available container width.
 * The leading half owns the ellipsis; the trailing half clips from the left.
 * No measurements, observers, path-layout assumptions or bidi direction tricks.
 * Text stays intact when it fits, and title always contains the full value.
 */
export function MiddleEllipsis({ text, className = "" }: { text: string; className?: string }) {
  const characters = Array.from(text);
  const half = Math.ceil(characters.length / 2);
  // Whitespace at the edge of either part is not painted ("echo hi" read
  // "echohi"), so split inside the nearest word after the middle.
  let middle = half;
  while (middle < characters.length && /\s/.test(characters[middle - 1] + characters[middle])) middle++;
  if (middle >= characters.length) middle = half;
  return (
    <span data-middle-ellipsis title={text} className={`inline-flex min-w-0 overflow-hidden whitespace-nowrap ${className}`}>
      <span data-middle-start className="min-w-0 truncate">{characters.slice(0, middle).join("")}</span>
      <span data-middle-end className="flex min-w-0 max-w-[50%] shrink-0 justify-end overflow-hidden">
        <span className="shrink-0">{characters.slice(middle).join("")}</span>
      </span>
    </span>
  );
}
