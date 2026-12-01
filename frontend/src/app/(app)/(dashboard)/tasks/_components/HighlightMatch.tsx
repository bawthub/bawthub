"use client";

import { Fragment } from "react";

/**
 * Highlights all occurrences of `query` within `text`.
 * Case-insensitive. Returns plain text when query is empty.
 */
export default function HighlightMatch({
  text,
  query,
}: {
  text: string;
  query?: string;
}) {
  if (!query?.trim() || !text) return <>{text}</>;

  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(${escaped})`, "gi");
  const parts = text.split(regex);

  if (parts.length === 1) return <>{text}</>;

  return (
    <>
      {parts.map((part, i) =>
        // When splitting with a capturing group, odd indices are matches
        i % 2 === 1 ? (
          <mark
            key={i}
            className="bg-yellow-300/25 text-inherit rounded-[2px] px-px"
          >
            {part}
          </mark>
        ) : (
          <Fragment key={i}>{part}</Fragment>
        ),
      )}
    </>
  );
}
