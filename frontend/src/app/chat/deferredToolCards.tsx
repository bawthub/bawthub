import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";

/**
 * Tool cards are drawn only where the reader can see them (TASK-3895).
 *
 * A reply mounts whole, so opening a chat used to build every card in its
 * mounted replies at once: hundreds of milliseconds on a phone. A settled card
 * now mounts as an empty box of the height it last had. Boxes near the view
 * become cards before the first paint, boxes the reader scrolls to become cards
 * in the same frame, and the rest fill in a few at a time while the pane is
 * idle.
 *
 * A box gets its card's text right after the first paint, clipped and
 * transparent, so the browser's own find reaches every card however it was
 * opened. Going to a match scrolls the box into view, which draws the card.
 *
 * Boxes carry no scroll anchor and no `.tool-card` class: only drawn cards hold
 * the reader's position. Outside a message list, cards draw directly.
 */

const NEAR_ON_MOUNT_PX = 300;
const NEAR_ON_SCROLL_PX = 800;
const IDLE_MS = 600;
/** Scrolling this long after a touch is the pane following a reply, not momentum. */
const MOMENTUM_MS = 3000;
/** Well after the opened chat has painted, and sooner than anyone can open Find. */
const TEXT_DELAY_MS = 300;
const FILL_GAP_MS = 50;
const FILL_BUDGET_MS = 8;
/** One header row. Low on purpose: a card may grow when drawn, not shrink. */
const UNKNOWN_HEIGHT_PX = 30;
const REMEMBERED_CARDS = 5000;

interface CardShape { height: number; ownsRow: boolean }
const shapes = new Map<string, CardShape>();
const observedKeys = new WeakMap<Element, string>();
let shapeObserver: ResizeObserver | null = null;

function rememberShape(key: string, shape: CardShape) {
  shapes.delete(key);
  shapes.set(key, shape);
  if (shapes.size > REMEMBERED_CARDS) shapes.delete(shapes.keys().next().value!);
}

function observeShape(element: HTMLElement, key: string): (() => void) | undefined {
  if (typeof ResizeObserver === "undefined") return;
  shapeObserver ??= new ResizeObserver((entries) => {
    for (const { target, borderBoxSize, contentRect } of entries) {
      const observed = observedKeys.get(target);
      const height = borderBoxSize?.[0]?.blockSize ?? contentRect.height;
      // A hidden pane or folded reply measures 0; that is not the card's height.
      if (observed && height > 0) rememberShape(observed, { height, ownsRow: (target as HTMLElement).dataset.toolOwnsRow === "true" });
    }
  });
  const observer = shapeObserver;
  observedKeys.set(element, key);
  observer.observe(element);
  return () => observer.unobserve(element);
}

class ToolCardPane {
  private scroller: RefObject<HTMLElement | null>;
  private boxes = new Map<HTMLElement, () => void>();
  private untexted = new Map<HTMLElement, () => string>();
  private textTimer: ReturnType<typeof setTimeout> | null = null;
  private passQueued = false;
  private fillTimer: ReturnType<typeof setTimeout> | null = null;
  private fillFrame = 0;
  private lastInput = 0;
  private lastActivity = 0;

  constructor(scroller: RefObject<HTMLElement | null>) { this.scroller = scroller; }

  add(box: HTMLElement, draw: () => void, text: () => string) {
    this.boxes.set(box, draw);
    this.untexted.set(box, text);
    if (!this.passQueued) {
      this.passQueued = true;
      // After this commit has placed the scroll position, before it paints.
      queueMicrotask(() => {
        this.passQueued = false;
        this.drawNear(NEAR_ON_MOUNT_PX);
      });
    }
    this.textTimer ??= setTimeout(() => this.writeText(), TEXT_DELAY_MS);
    this.scheduleFill(IDLE_MS);
    return () => { this.boxes.delete(box); this.untexted.delete(box); };
  }

  attach() {
    const scroller = this.scroller.current;
    if (!scroller) return;
    const active = () => { this.lastInput = this.lastActivity = Date.now(); };
    const onScroll = () => {
      // The pane scrolls itself to stay at the bottom, also when a filled box
      // grows. Only the reader's own scrolling holds the fill back.
      if (Date.now() - this.lastInput < MOMENTUM_MS) this.lastActivity = Date.now();
      this.drawNear(NEAR_ON_SCROLL_PX);
    };
    const onKey = (event: KeyboardEvent) => {
      active();
      // The browser's find needs the text of every card.
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") this.draw([...this.boxes.keys()]);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    scroller.addEventListener("wheel", active, { passive: true });
    scroller.addEventListener("touchmove", active, { passive: true });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", active, { capture: true, passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      scroller.removeEventListener("wheel", active);
      scroller.removeEventListener("touchmove", active);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", active, true);
      if (this.fillTimer) clearTimeout(this.fillTimer);
      this.fillTimer = null;
      cancelAnimationFrame(this.fillFrame);
      if (this.textTimer) clearTimeout(this.textTimer);
      this.textTimer = null;
    };
  }

  /** React renders no children in a box, so its text can be set directly. */
  private writeText() {
    this.textTimer = null;
    for (const [box, text] of this.untexted) if (this.boxes.has(box)) box.textContent = text();
    this.untexted.clear();
  }

  private draw(boxes: HTMLElement[]) {
    const draws = boxes.flatMap((box) => this.boxes.get(box) ?? []);
    for (const box of boxes) this.boxes.delete(box);
    if (draws.length) flushSync(() => { for (const draw of draws) draw(); });
  }

  private drawNear(margin: number) {
    if (!this.boxes.size) return;
    const scroller = this.scroller.current;
    const view = scroller?.getBoundingClientRect();
    this.draw([...this.boxes.keys()].filter((box) => {
      // No layout to judge by, or a card shown over the transcript in a dialog.
      if (!scroller || !view?.height || !scroller.contains(box)) return true;
      const { top, bottom } = box.getBoundingClientRect();
      return bottom >= view.top - margin && top <= view.bottom + margin;
    }));
  }

  private scheduleFill(delay: number) {
    if (this.fillTimer) return;
    // In a frame, whose scroll events come first. Drawn between the browser's Find
    // jumping and its scroll event, a card made the jump look like layout, and the
    // pane went back to its bottom (TASK-4767).
    this.fillTimer = setTimeout(() => { this.fillFrame = requestAnimationFrame(() => {
      this.fillTimer = null;
      const wait = this.lastActivity + IDLE_MS - Date.now();
      if (wait > 0) { this.scheduleFill(wait); return; }
      const began = performance.now();
      // Newest first: the reader scrolls up from the end.
      while (this.boxes.size && performance.now() - began < FILL_BUDGET_MS) this.draw([[...this.boxes.keys()].at(-1)!]);
      if (this.boxes.size) this.scheduleFill(FILL_GAP_MS);
    }); }, delay);
  }
}

const PaneContext = createContext<ToolCardPane | null>(null);

/** Wraps a transcript whose tool cards may wait until they are near the view. */
export function DeferredToolCards({ scrollerRef, children }: { scrollerRef: RefObject<HTMLElement | null>; children: ReactNode }) {
  const [pane] = useState(() => new ToolCardPane(scrollerRef));
  useEffect(() => pane.attach(), [pane]);
  return <PaneContext.Provider value={pane}>{children}</PaneContext.Provider>;
}

/** Every string in a card's data, as one line for the browser's find. */
export function findableText(...values: unknown[]): string {
  const strings: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === "string") strings.push(value);
    else if (typeof value === "number") strings.push(String(value));
    else if (value && typeof value === "object") Object.values(value).forEach(collect);
  };
  values.forEach(collect);
  return strings.join(" ");
}

/** The box to render instead of the card, or null once the card is drawn. A
 * running card always draws, and a drawn card stays drawn while mounted.
 * `pictures` gives the box the card's own columns (`toolGroupColumns`). */
export function useDeferredToolCard(key: string, running: boolean, text: () => string, pictures = false): ReactNode {
  const pane = useContext(PaneContext);
  const boxRef = useRef<HTMLDivElement>(null);
  const textRef = useRef(text);
  useLayoutEffect(() => { textRef.current = text; });
  const [drawn, setDrawn] = useState(() => !pane || running);
  if (running && !drawn) setDrawn(true);
  useLayoutEffect(() => {
    if (drawn || !pane || !boxRef.current) return;
    return pane.add(boxRef.current, () => setDrawn(true), () => textRef.current());
  }, [drawn, pane]);
  if (drawn || running) return null;
  const shape = shapes.get(key);
  return (
    <div ref={boxRef} data-tool-card-box data-tool-pictures={pictures || undefined} aria-hidden="true"
      style={{ height: shape?.height ?? UNKNOWN_HEIGHT_PX, minWidth: 0, contain: "strict", overflow: "hidden", whiteSpace: "nowrap", color: "transparent", gridColumn: shape?.ownsRow ? "1 / -1" : undefined }} />
  );
}

/** Remembers a drawn card's height, for the next time it mounts as a box. */
export function useRememberedToolCardShape(cardRef: RefObject<HTMLElement | null>, key: string) {
  const pane = useContext(PaneContext);
  useEffect(() => pane && cardRef.current ? observeShape(cardRef.current, key) : undefined, [pane, cardRef, key]);
}
