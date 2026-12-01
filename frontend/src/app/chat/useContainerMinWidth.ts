import { useLayoutEffect, useRef, useState } from "react";

/** Tracks whether an element, rather than the viewport, clears a width threshold. */
export function useContainerMinWidth<T extends HTMLElement>(minWidth: number) {
  const containerRef = useRef<T>(null);
  const [isWide, setIsWide] = useState(false);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const update = (width: number) => setIsWide(width >= minWidth);
    update(element.getBoundingClientRect().width);

    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      update(entry.contentBoxSize?.[0]?.inlineSize ?? entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [minWidth]);

  return [containerRef, isWide] as const;
}
