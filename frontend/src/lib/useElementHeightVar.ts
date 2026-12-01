import { useLayoutEffect, type RefObject } from "react";

/**
 * Publish an element's rendered height as a CSS custom property on <html>,
 * kept current with a ResizeObserver and removed on unmount.
 *
 * Layout code that has to subtract sticky or fixed chrome (the dashboard top
 * padding, a full-height card wall) reads the variable instead of measuring
 * the chrome itself. Runs in a layout effect so the value is set before the
 * first paint. `deps` re-attaches when the measured element is swapped (for
 * example a portal target that resolves after mount).
 */
export function useElementHeightVar(
  ref: RefObject<HTMLElement | null>,
  cssVar: `--${string}`,
  deps: readonly unknown[] = [],
): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const write = () => {
      root.style.setProperty(cssVar, `${Math.round(el.getBoundingClientRect().height)}px`);
    };
    write();
    const ro = new ResizeObserver(write);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty(cssVar);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- caller-supplied deps
  }, [ref, cssVar, ...deps]);
}
