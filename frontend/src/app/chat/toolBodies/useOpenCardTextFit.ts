import { useLayoutEffect, useRef } from "react";
import { OPEN_TEXT_HEIGHT } from "./ToolBodyLayout";

/** Scrolling text never gets shorter than this, however much sits around it. */
const MIN_TEXT = "6rem";

/**
 * Caps a scrolling pane inside an opened card so that it and the rows around it
 * (path, details, footer) together fill the height the live text had. Those
 * rows wrap on a phone, so their height is measured, not assumed: before paint,
 * when the call changes status and when the card changes width. Opening Request
 * or Raw is the reader's own growth and does not squeeze the text.
 */
export function useOpenCardTextFit<T extends HTMLElement>(enabled: boolean, maxHeight: string, status: string) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const pane = ref.current;
    const card = pane?.closest<HTMLElement>(".tool-card");
    if (!pane || !card || !enabled) return;
    const fit = () => {
      const head = card.querySelector<HTMLElement>(".tool-card-head")?.offsetHeight ?? 0;
      let opened = 0;
      card.querySelectorAll<HTMLElement>("[data-tool-request-full], [data-tool-raw]").forEach((el) => { opened += el.offsetHeight; });
      const around = Math.max(0, card.offsetHeight - head - pane.offsetHeight - opened);
      pane.style.maxHeight = `min(${maxHeight}, max(${MIN_TEXT}, calc(${OPEN_TEXT_HEIGHT} - ${around}px)))`;
    };
    fit();
    let width = card.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (card.offsetWidth === width) return;
      width = card.offsetWidth;
      fit();
    });
    observer.observe(card);
    return () => { observer.disconnect(); pane.style.maxHeight = maxHeight; };
  }, [enabled, maxHeight, status]);
  return ref;
}
