import { useLayoutEffect, useMemo, useRef, useState } from "react";

/** How many of the given widths an element, rather than the viewport, clears.
 *  Pass a constant list: a new array on each render observes again. */
export function useContainerWidthStep<T extends HTMLElement>(minWidths: readonly number[]) {
  const containerRef = useRef<T>(null);
  const [step, setStep] = useState(0);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    const update = (width: number) => setStep(minWidths.filter((minWidth) => width >= minWidth).length);
    update(element.getBoundingClientRect().width);

    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      update(entry.contentBoxSize?.[0]?.inlineSize ?? entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [minWidths]);

  return [containerRef, step] as const;
}

/** Tracks whether an element clears one width threshold. */
export function useContainerMinWidth<T extends HTMLElement>(minWidth: number) {
  const [containerRef, step] = useContainerWidthStep<T>(useMemo(() => [minWidth], [minWidth]));
  return [containerRef, step > 0] as const;
}
