"use client";
import { useEffect, useSyncExternalStore, type RefObject } from "react";
import { PANE_CLEAR_ATTR } from "@/lib/toolChipColors";

/**
 * TASK-2026: when the saved pane background is see-through, the card's Frame
 * fill must not paint under its panes. CSS can't cut holes in a background, so
 * the fill moves to a `::after` layer (globals.css) masked by an SVG with one
 * rounded hole per outer pane. This hook measures those holes.
 *
 * Gated: it does nothing unless the root carries `data-tool-pane-clear`
 * (set by applyToolChipColors when pane opacity < 100) AND the card is
 * mounted, showing its body and not an agent container. At default settings no
 * observer exists and the card keeps its original CSS.
 */

const listeners = new Set<() => void>();
let rootObserver: MutationObserver | null = null;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!rootObserver && typeof MutationObserver !== "undefined") {
    rootObserver = new MutationObserver(() => listeners.forEach((l) => l()));
    rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: [PANE_CLEAR_ATTR] });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      rootObserver?.disconnect();
      rootObserver = null;
    }
  };
}

const paneClear = () => document.documentElement.hasAttribute(PANE_CLEAR_ATTR);

/** True while the saved pane background is below 100% opacity. */
function usePaneClear(): boolean {
  return useSyncExternalStore(subscribe, paneClear, () => false);
}

/** Outer panes only; a nested pane sits inside its parent's hole. */
function outerPanes(card: HTMLElement): HTMLElement[] {
  return Array.from(card.querySelectorAll<HTMLElement>(".tool-card-body .tool-pane")).filter(
    (pane) => !pane.parentElement?.closest(".tool-pane") && pane.closest(".tool-card") === card,
  );
}

/** SVG mask (alpha): opaque card box minus one rounded rect per pane. */
function paneMaskSvg(width: number, height: number, holes: Array<{ x: number; y: number; w: number; h: number; r: number }>): string {
  const n = (v: number) => Math.round(v * 100) / 100;
  let d = `M0 0H${n(width)}V${n(height)}H0Z`;
  for (const { x, y, w, h, r } of holes) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    d += `M${n(x + rr)} ${n(y)}H${n(x + w - rr)}A${n(rr)} ${n(rr)} 0 0 1 ${n(x + w)} ${n(y + rr)}V${n(y + h - rr)}`
      + `A${n(rr)} ${n(rr)} 0 0 1 ${n(x + w - rr)} ${n(y + h)}H${n(x + rr)}A${n(rr)} ${n(rr)} 0 0 1 ${n(x)} ${n(y + h - rr)}`
      + `V${n(y + rr)}A${n(rr)} ${n(rr)} 0 0 1 ${n(x + rr)} ${n(y)}Z`;
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${n(width)}" height="${n(height)}" viewBox="0 0 ${n(width)} ${n(height)}" preserveAspectRatio="none"><path fill-rule="evenodd" d="${d}"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

export function useToolPaneMask(cardRef: RefObject<HTMLElement | null>, active: boolean): void {
  const clear = usePaneClear();
  const on = clear && active;
  useEffect(() => {
    const card = cardRef.current;
    if (!on || !card) return;
    let frame = 0;
    let lastMask = "";
    let observed = new Set<HTMLElement>();
    const resize = new ResizeObserver(() => schedule());
    const mutate = new MutationObserver(() => schedule());

    function measure() {
      frame = 0;
      if (!card) return;
      const box = card.getBoundingClientRect();
      // Layout size, immune to the enter animation's transform.
      const width = card.clientWidth;
      const height = card.clientHeight;
      if (!width || !height) return;
      const scale = box.width / card.offsetWidth || 1;
      const panes = outerPanes(card);
      const holes = panes.map((pane) => {
        const r = pane.getBoundingClientRect();
        return {
          x: (r.left - box.left) / scale - card.clientLeft,
          y: (r.top - box.top) / scale - card.clientTop,
          w: r.width / scale,
          h: r.height / scale,
          r: parseFloat(getComputedStyle(pane).borderTopLeftRadius) || 0,
        };
      });
      const mask = paneMaskSvg(width, height, holes);
      if (mask !== lastMask) {
        lastMask = mask;
        card.style.setProperty("--tool-pane-mask", mask);
        card.setAttribute("data-pane-mask", "");
      }
      // Panes can move without the card resizing (column drag): watch them too.
      const next = new Set(panes);
      observed.forEach((p) => { if (!next.has(p)) resize.unobserve(p); });
      next.forEach((p) => { if (!observed.has(p)) resize.observe(p); });
      observed = next;
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure);
    }

    resize.observe(card);
    mutate.observe(card, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
    schedule();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      resize.disconnect();
      mutate.disconnect();
      card.style.removeProperty("--tool-pane-mask");
      card.removeAttribute("data-pane-mask");
    };
  }, [cardRef, on]);
}
