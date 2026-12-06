import { useCallback, useLayoutEffect, useReducer, useRef } from "react";
import { flushSync } from "react-dom";
import { measureElement as measureVirtualRow, type Virtualizer } from "@tanstack/react-virtual";

type ChatVirtualizer = Virtualizer<HTMLDivElement, Element>;

/**
 * TASK-2813: apply a committed row's ResizeObserver measurement before paint.
 *
 * Committed rows are absolute inside a box sized by `getTotalSize()`. When one
 * grows without a React commit of its own (the stats bar mounting as the live
 * reply turns into a committed row, a late usage update, an image decode), the
 * virtualizer learns the size in its ResizeObserver but only schedules a normal
 * React update, which runs after the browser paints. For that frame the row
 * overflows the stale box, the transcript's bottom padding is gone and the
 * followed bottom shows the row flush against the composer; next frame the box
 * catches up and it springs back. Re-rendering synchronously in the same
 * observer phase lets the box and the scroll pin (MessageList's layout effect
 * on the total size) land in the frame that paints.
 *
 * Only observer measurements flush; ref-time measurements already happen in a
 * React commit. While the live reply sits in normal flow (`inFlow`) its box
 * grows with it, so streaming keeps the cheaper scheduled update.
 */
export function useSameFrameRowResize(inFlow: boolean) {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const inFlowRef = useRef(inFlow);
  // Layout phase, so the observer that follows this commit reads it.
  useLayoutEffect(() => {
    inFlowRef.current = inFlow;
  }, [inFlow]);
  const delivery = useRef<"idle" | "observed" | "changed">("idle");

  const measureElement = useCallback(
    (element: Element, entry: ResizeObserverEntry | undefined, instance: ChatVirtualizer) => {
      if (entry && delivery.current === "idle") {
        delivery.current = "observed";
        // Microtasks run after this observer callback and before paint.
        queueMicrotask(() => {
          const changed = delivery.current === "changed";
          delivery.current = "idle";
          if (changed && !inFlowRef.current) flushSync(rerender);
        });
      }
      return measureVirtualRow(element, entry, instance);
    },
    [],
  );

  const onChange = useCallback(() => {
    if (delivery.current === "observed") delivery.current = "changed";
  }, []);

  return { measureElement, onChange };
}
