import { useLayoutEffect, useState, type RefObject } from "react";

type HeightObserver = new (callback: () => void) => { observe(el: Element): void; disconnect(): void };

/**
 * Report `el.offsetHeight` now and on every resize. Returns the cleanup.
 * `Observer` is injectable so the contract is testable without a DOM.
 */
export function observeHeight(
  el: HTMLElement,
  onHeight: (height: number) => void,
  Observer: HeightObserver = ResizeObserver,
): () => void {
  const update = () => onHeight(el.offsetHeight);
  update();
  const observer = new Observer(update);
  observer.observe(el);
  return () => observer.disconnect();
}

/** The element's rendered height, or null until the first layout. */
export function useObservedHeight(ref: RefObject<HTMLElement | null>): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    return el ? observeHeight(el, setHeight) : undefined;
  }, [ref]);
  return height;
}
