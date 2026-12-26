"use client";

import { Children, useLayoutEffect, useRef, type ReactNode } from "react";
import { placeTiles } from "../_lib/shortestColumn";

const GAP = 12;

/**
 * Tiles of different heights in 2, 3 or 4 columns, in reading order across the
 * top. They stay in order in the page, so Tab and screen readers go newest
 * first too; only their position is set, from their real heights. The observer
 * reports before the browser paints, so tiles are never seen unplaced.
 */
export default function GalleryColumns({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const keys = Children.toArray(children).map((child) => (child as { key?: string }).key).join();

  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const tiles = [...root.children] as HTMLElement[];
    const place = () => {
      const columns = Number(getComputedStyle(root).getPropertyValue("--cols"));
      const { spots, height } = placeTiles(tiles.map((tile) => tile.offsetHeight), columns, GAP);
      spots.forEach(({ column, top }, index) => {
        tiles[index].style.top = `${top}px`;
        tiles[index].style.left = `calc(${column} * (100% + ${GAP}px) / ${columns})`;
      });
      root.style.height = `${height}px`;
    };
    const observer = new ResizeObserver(place);
    for (const tile of tiles) observer.observe(tile);
    if (!tiles.length) place();
    return () => observer.disconnect();
  }, [keys]);

  return (
    <div ref={ref} className="relative [--cols:2] @[34rem]:[--cols:3] @[56rem]:[--cols:4]">
      {Children.map(children, (child) => (
        <div className="absolute" style={{ width: `calc((100% + ${GAP}px) / var(--cols) - ${GAP}px)` }}>{child}</div>
      ))}
    </div>
  );
}
