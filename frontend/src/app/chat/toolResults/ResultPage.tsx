"use client";

import React, { useState } from "react";
import { ACTION } from "./ResultBodyParts";
import { useToolFullView } from "../toolFullView";

/** A fixed DOM budget, not a "show more" that eventually mounts the whole payload.
 *  A card the reader clicked open shows every row it was given. */
export function ResultPage<T>({ items, children, noun = "returned rows" }: {
  items: readonly T[];
  children: (page: readonly T[]) => React.ReactNode;
  noun?: string;
}) {
  const [requestedPage, setPage] = useState(0);
  const size = useToolFullView() ? Math.max(items.length, 1) : 20;
  const last = Math.max(0, Math.ceil(items.length / size) - 1);
  const page = Math.min(requestedPage, last);
  const start = page * size;
  return (
    <>
      {children(items.slice(start, start + size))}
      {items.length > size && (
        <nav aria-label={`Pages of ${noun}`} className="flex min-w-0 flex-wrap items-center gap-2 text-caption text-white/65">
          <span aria-live="polite">{start + 1}–{Math.min(start + size, items.length)} of {items.length} {noun}</span>
          <button type="button" className={`${ACTION} min-h-11 disabled:opacity-40`} disabled={page === 0}
            onClick={event => { event.stopPropagation(); setPage(page - 1); }}>Previous</button>
          <button type="button" className={`${ACTION} min-h-11 disabled:opacity-40`} disabled={page === last}
            onClick={event => { event.stopPropagation(); setPage(page + 1); }}>Next</button>
        </nav>
      )}
    </>
  );
}
