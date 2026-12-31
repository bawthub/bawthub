/**
 * The Playground viewer's bars (toolbar, title, description) float over the
 * content, so moving them never resizes or moves what the reader is looking at
 * (TASK-4145; the description's own rule was TASK-3916).
 *
 *  - At the top the content starts below the bars, in room left for them above
 *    it. They scroll off with that room, like any page's header, so the top of
 *    the content is never behind them, and come back with it the same way.
 *  - Further down, scrolling back a little slides the toolbar and title in over
 *    the content; scrolling on slides them away. The description opens out
 *    below them when the reader gets back to the top.
 *  - Full screen leaves no room and starts without the bars.
 *
 * The room is padding on the viewer's own scroller, or inside the frame for a
 * web page that scrolls itself (`frameBridge`). A page that can't scroll as a
 * whole, like one built of panels, is fitted below the bars instead, and they
 * stay: over it they would hide its top for good, and making room each time
 * they came back would resize it under the reader's finger (TASK-5027).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { BARS_MESSAGE, REACH_MESSAGE, SCROLL_MESSAGE } from "./api";
import { watchReach, type Reach } from "./frameBridge";

/** Finger travel that counts as scrolling away, and back, so a small wobble does neither. */
const AWAY = 16;
const BACK = 24;
/** This close to the top of the content the bars wait for their room, rather than cover it. */
const NEAR_TOP = 120;
const SLIDE_MS = 200;

/**
 * `rest`: in their room, moving with it. `over`: held at the top of the window,
 * over the content. `slim`: the description stays folded while they leave the
 * room, because they came back without it.
 */
export type Bars = { at: "rest" | "over" | "away"; slim: boolean; turned: number };

/**
 * `y` is measured from the top of the content, so it is negative in the room
 * above it. `padded`: that room scrolls with the content.
 */
export type Place = { y: number; top: boolean; room: boolean; padded: boolean };

const AT_REST: Bars = { at: "rest", slim: false, turned: 0 };

export function nextBars(bars: Bars, { y, top, room, padded }: Place, full: boolean): Bars {
  if (!full) {
    if (top) return { ...AT_REST, turned: y };
    if (bars.at !== "over" && room) return { ...bars, at: "rest", turned: y };
    if (bars.at === "rest" && padded) return { at: "away", slim: false, turned: y };
  }
  if (bars.at === "away") {
    // Near the top nothing adds up, or scrolling on down out of it would bring them back.
    if (!full && padded && y < NEAR_TOP) return { ...bars, turned: y };
    const turned = Math.max(bars.turned, y);
    return turned - y >= BACK ? { at: "over", slim: false, turned: y } : { ...bars, turned };
  }
  const turned = Math.min(bars.turned, y);
  if (y - turned < AWAY) return { ...bars, turned };
  return room && !full ? { at: "rest", slim: true, turned: y } : { at: "away", slim: false, turned: y };
}

/**
 * Where the reader is in a framed page. Scrolling something inside it (`inner`)
 * counts as scrolling, but only the page's own scroll moves its room out of
 * view (TASK-4271).
 */
export function framePlace({ y, pad, inner }: { y: number; pad: number; inner: number }): Place {
  return { y: y + inner, top: y + pad + (pad ? 0 : inner) <= 1, room: y < 0, padded: pad > 0 };
}

/**
 * Where the bars go: how tall they are and how much of that is above the
 * window. `room` is how much of their room is in view; whatever they do, their
 * bottom edge is never above it, or it would show as a gap. `slim` is their
 * height without the description.
 */
export function placeBars({ at, slim: folded }: Bars, room: number, rest: number, slim: number) {
  if (at === "over") return { height: Math.max(slim, room), up: 0 };
  const height = room > 0 && !folded ? rest : Math.max(slim, room);
  return { height, up: height - room };
}

/**
 * Where the bars' room goes: on the scroller or inside the frame, or nowhere;
 * and how much of the frame they cover once its room has gone. `tall` is a
 * framed page that scrolls as a whole; one that doesn't stays below the bars.
 */
export function barsRoom({ full, framed, tall, at, rest, slim }: {
  full: boolean; framed: boolean; tall: boolean; at: Bars["at"]; rest: number; slim: number;
}) {
  const scroller = full || (framed && tall) ? 0 : rest;
  return { scroller, frame: tall && !full ? rest : 0, cover: framed && at === "over" ? slim : 0 };
}

/** The next place, holding the bars still while one of their menus is open: it would go with them. */
function following(bars: Bars, place: Place, full: boolean, menu: boolean): Bars {
  const next = nextBars(bars, place, full);
  if (!menu || place.top) return next;
  return next.at === "over" || place.padded ? { ...next, at: "over", slim: false } : bars;
}

const hasOpenMenu = (bars: RefObject<HTMLElement | null>) => !!bars.current?.querySelector("[aria-expanded=true]");

/** `open`: how much of the description shows; null for all of it. */
function fit({ current: bars }: RefObject<HTMLElement | null>, { current: fold }: RefObject<HTMLElement | null>, up: number, open: number | null) {
  if (!bars || !fold) return;
  fold.style.height = open === null ? "" : `${open}px`;
  // Folded, nothing in it can be reached.
  fold.style.visibility = open === 0 ? "hidden" : "";
  // None at all when they are fully in: a moved box would hold what opens from it.
  bars.style.translate = up ? `0 ${-up}px` : "";
}

/** The bars' height with the description and without it, however it stands now. */
function sizes(bars: HTMLElement, fold: HTMLElement) {
  const { height } = fold.style;
  fold.style.height = "";
  const rest = bars.offsetHeight;
  fold.style.height = "0px";
  const slim = bars.offsetHeight;
  fold.style.height = height;
  return { rest, slim };
}

type Room = { pad: number; cover: number };

function tellFrame(outer: HTMLElement | null, room: Room) {
  outer?.querySelector("iframe")?.contentWindow?.postMessage({ type: BARS_MESSAGE, ...room }, "*");
}

/** Keeps what the reader sees in place by scrolling; returns how far the content still moved. */
function setRoom(outer: HTMLElement, pad: number, was: number): number {
  const top = outer.scrollTop;
  outer.style.paddingTop = `${pad}px`;
  if (top > 0) outer.scrollTop = top + pad - was;
  return pad - was - (outer.scrollTop - top);
}

/** What scrolling doesn't account for slides into place instead of jumping. */
function slide(content: HTMLElement, moved: number) {
  if (Math.abs(moved) < 1 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  for (const running of content.getAnimations()) running.cancel();
  content.animate([{ transform: `translateY(${-moved}px)` }, { transform: "none" }], { duration: SLIDE_MS, easing: "ease-out" });
}

/** From wherever a slide still under way has them. */
function slideBars({ current: bars }: RefObject<HTMLElement | null>, moved: number) {
  if (bars) slide(bars, moved - new DOMMatrixReadOnly(getComputedStyle(bars).transform).m42);
}

/** How far the viewer's own scroller is from its top; a bounce past either end doesn't count. */
const scrolledBy = ({ current: outer }: RefObject<HTMLElement | null>) =>
  (outer ? Math.min(Math.max(0, outer.scrollTop), outer.scrollHeight - outer.clientHeight) : 0);

export function useViewerBars({ scroller, content, bars, description, full, frame, frozen, onEscape }: {
  scroller: RefObject<HTMLElement | null>;
  content: RefObject<HTMLElement | null>;
  bars: RefObject<HTMLElement | null>;
  /** The part of the bars that folds away; its one child keeps its own height. */
  description: RefObject<HTMLElement | null>;
  full: boolean;
  /** What is open is a web page in a frame that reports to `useViewerBars`. */
  frame: boolean;
  /** A picture is being taken, which scrolls the page by itself. */
  frozen: boolean;
  onEscape: () => void;
}) {
  const [at, setAt] = useState<Bars["at"]>("rest");
  const now = useRef<Bars>(AT_REST);
  const [{ rest, slim }, setSize] = useState({ rest: 0, slim: 0 });
  // Null until the page has reported; `ready` once it stands where it will stay.
  const [tall, setTall] = useState<boolean | null>(null);
  const [ready, setReady] = useState(!frame);
  // A page that says nothing: its own rules stop our script, or a link took the frame to another site.
  const [silent, setSilent] = useState(false);
  // The reader has made the page bigger or smaller inside its frame.
  const [pageZoomed, setPageZoomed] = useState(false);
  // `gone`: how far the reader has scrolled into the bars' room and past it.
  const live = useRef({ full, frozen, onEscape, tall: false, gone: 0, rest: 0, slim: 0, pad: 0, room: { pad: 0, cover: 0 } });
  useLayoutEffect(() => { Object.assign(live.current, { full, frozen, onEscape }); });

  /** Straight to the element: a render for every step of a scroll would trail behind it. */
  const place = useCallback((state: Bars) => {
    const { rest, slim, gone, tall, full } = live.current;
    if (!rest) return 0;
    const scrolls = !frame || tall;
    const room = full ? 0 : Math.max(0, rest - (scrolls ? gone : 0));
    const { height, up } = placeBars(state, room, rest, slim);
    fit(bars, description, up, height < rest ? height - slim : null);
    return height - up;
  }, [bars, description, frame]);

  const change = useCallback((to: Bars) => {
    const { full, tall } = live.current;
    const next = frame && !tall && !full ? AT_REST : to;
    const was = now.current;
    now.current = next;
    // Both for where the reader is now, so only what the scroll doesn't explain is animated.
    const before = was.at === next.at ? 0 : place(was);
    const after = place(next);
    if (was.at === next.at) return;
    setAt(next.at);
    if (before !== after) slideBars(bars, after - before);
  }, [bars, frame, place]);
  /** Not while one of their menus is open, which would go with them. */
  const hide = useCallback(() => {
    if (now.current.at !== "away" && !hasOpenMenu(bars)) change({ ...now.current, at: "away", slim: false });
  }, [bars, change]);
  const show = useCallback((atTop = false) => {
    if (atTop) live.current.gone = 0;
    if (!live.current.full && live.current.gone <= 1) change({ ...now.current, at: "rest", slim: false });
    else if (now.current.at === "away" || live.current.gone > 1) change({ ...now.current, at: "over", slim: false });
  }, [change]);

  // Full screen opens on the page alone; leaving it brings the bars back.
  const wasFull = useRef(full);
  useLayoutEffect(() => {
    if (wasFull.current === full) return;
    wasFull.current = full;
    change({ ...now.current, at: full ? "away" : "over", slim: false });
  }, [full, change]);

  useLayoutEffect(() => {
    const el = bars.current;
    const fold = description.current;
    if (!el || !fold) return;
    const measure = () => {
      const { rest, slim } = sizes(el, fold);
      if (rest === live.current.rest && slim === live.current.slim) return;
      Object.assign(live.current, { rest, slim });
      setSize({ rest, slim });
      place(now.current);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    // Folded, a change in the description doesn't show in the bars.
    if (fold.firstElementChild) observer.observe(fold.firstElementChild);
    return () => observer.disconnect();
  }, [bars, description, place]);

  const room = barsRoom({ full, framed: frame, tall: !!tall, at, rest, slim });
  const settled = useRef<{ pad: number; tall: boolean | null } | null>(null);
  /** Takes in where the viewer's own scroller stands. */
  const readScroller = useCallback(() => {
    if (frame || live.current.frozen) return;
    const { pad } = live.current;
    const gone = scrolledBy(scroller);
    live.current.gone = gone;
    change(following(now.current, { y: gone - pad, top: gone <= 1, room: gone < pad, padded: pad > 0 }, live.current.full, hasOpenMenu(bars)));
  }, [scroller, bars, frame, change]);
  useLayoutEffect(() => {
    const outer = scroller.current;
    if (!outer || !rest) return;
    const was = settled.current;
    settled.current = { pad: room.scroller, tall };
    live.current.pad = room.scroller;
    if (was?.pad === room.scroller) return;
    const moved = setRoom(outer, room.scroller, was?.pad ?? 0);
    if (was && was.tall === tall && content.current) slide(content.current, moved);
    readScroller();
  }, [scroller, content, room.scroller, rest, tall, readScroller]);

  useLayoutEffect(() => {
    live.current.room = { pad: room.frame, cover: room.cover };
    if (frame && !frozen) tellFrame(scroller.current, live.current.room);
  }, [scroller, frame, frozen, room.frame, room.cover]);

  useEffect(() => {
    const outer = scroller.current;
    if (!outer) return;
    const reach = (what: Reach) => {
      if (what === "escape") live.current.onEscape();
      else if (what === "ask") show();
      // Where the page can scroll, how far it scrolled says it better.
      else if (what === "pull") { if (live.current.full) show(); }
      else if (!live.current.full) return;
      else if (what === "edge") show();
      else hide();
    };
    const onMessage = (event: MessageEvent) => {
      const page = outer.querySelector("iframe")?.contentWindow;
      if (!page || event.source !== page) return;
      const data = event.data as { type?: unknown; y?: unknown; inner?: unknown; pad?: unknown; zoom?: unknown; tall?: unknown; what?: unknown } | null;
      if (data?.type === REACH_MESSAGE) reach(data.what as Reach);
      if (data?.type !== SCROLL_MESSAGE || typeof data.y !== "number" || typeof data.pad !== "number") return;
      heard = true;
      setSilent(false);
      setPageZoomed(typeof data.zoom === "number" && data.zoom !== 1);
      if (live.current.frozen) return;
      const inner = typeof data.inner === "number" ? data.inner : 0;
      setTall(data.tall === true);
      Object.assign(live.current, { tall: data.tall === true, gone: data.y + data.pad });
      change(following(now.current, framePlace({ y: data.y, pad: data.pad, inner }), live.current.full, hasOpenMenu(bars)));
      // A page that has just loaded doesn't have its room yet.
      if (data.pad !== live.current.room.pad) tellFrame(outer, live.current.room);
      else if ((data.tall === true) === (data.pad > 0) || live.current.full) setReady(true);
    };
    // Our script answers this; a page without it can't move the bars, so they stay.
    let heard = false;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const onLoad = () => {
      heard = false;
      setPageZoomed(false);
      tellFrame(outer, live.current.room);
      clearTimeout(waiting);
      waiting = setTimeout(() => {
        if (heard) return;
        live.current.tall = false;
        setTall(false);
        setSilent(true);
        setReady(true);
        if (!live.current.full) show(true);
      }, 400);
    };
    const stopReach = watchReach(outer, reach);
    outer.addEventListener("scroll", readScroller, { passive: true });
    if (frame) outer.addEventListener("load", onLoad, true);
    window.addEventListener("message", onMessage);
    return () => {
      clearTimeout(waiting);
      stopReach();
      outer.removeEventListener("scroll", readScroller);
      outer.removeEventListener("load", onLoad, true);
      window.removeEventListener("message", onMessage);
    };
  }, [scroller, bars, frame, change, hide, show, readScroller]);

  return { shown: at !== "away", ready, silent, pageZoomed, hide, show };
}
