/**
 * The Playground viewer's bars (toolbar, title, description) float over the
 * content and slide away as one, so hiding them never resizes or moves what the
 * reader is looking at (TASK-4145; the description's own rule was TASK-3916).
 *
 *  - At the top the content starts below the bars, in room (`rest`) left for
 *    them above it. Scrolling past that room slides the bars away; scrolling
 *    back a little brings the toolbar and title back over the content. They
 *    are never away while that room is in view, or it would be an empty gap.
 *  - Full screen leaves no room and starts without the bars.
 *
 * The room is padding on the viewer's own scroller, or inside the frame for a
 * web page that scrolls itself (`frameBridge`). A page that can't scroll as a
 * whole, like one built of panels, is fitted below the bars instead and takes
 * their place while the reader is away from its top.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { BARS_MESSAGE, REACH_MESSAGE, SCROLL_MESSAGE } from "./api";
import { watchReach, type Reach } from "./frameBridge";

/** Finger travel that counts as scrolling away, and back, so a small wobble does neither. */
const AWAY = 16;
const BACK = 24;
const SLIDE_MS = 200;

/** `y` is measured from the top of the content, so it is negative in the room above it. */
export type Bars = { shown: boolean; note: boolean; turned: number };

/** `room`: some of the empty room left for the bars is in view, so without them it would show as a gap. */
export type Place = { y: number; top: boolean; room: boolean };

export function nextBars(bars: Bars, { y, top, room }: Place, full: boolean): Bars {
  if (top && !full) return { shown: true, note: true, turned: y };
  const gap = room && !full;
  if (bars.shown) {
    const turned = Math.min(bars.turned, y);
    return !gap && y - turned >= AWAY ? { ...bars, shown: false, turned: y } : { ...bars, turned };
  }
  const turned = Math.max(bars.turned, y);
  return gap || turned - y >= BACK ? { shown: true, note: false, turned: y } : { ...bars, turned };
}

/**
 * Where the reader is in a framed page. Scrolling something inside it (`inner`)
 * counts as scrolling, but only the page's own scroll moves its room out of
 * view (TASK-4271).
 */
export function framePlace({ y, pad, inner }: { y: number; pad: number; inner: number }): Place {
  return { y: y + inner, top: y + pad + (pad ? 0 : inner) <= 1, room: y < 0 };
}

/**
 * Where the bars' room goes: on the scroller or inside the frame, or nowhere;
 * and how much of the frame they cover. `tall` is a framed page that scrolls as
 * a whole; one that doesn't starts below the bars and gets their place once the
 * reader has left the top.
 */
export function barsRoom({ full, framed, tall, shown, atTop, rest, height }: {
  full: boolean; framed: boolean; tall: boolean; shown: boolean; atTop: boolean; rest: number; height: number;
}) {
  const scroller = full || (framed && (tall || !shown || !atTop)) ? 0 : rest;
  return { scroller, frame: tall && !full ? rest : 0, cover: framed && shown && !scroller ? height : 0 };
}

const hasOpenMenu = (bars: RefObject<HTMLElement | null>) => !!bars.current?.querySelector("[aria-expanded=true]");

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

/** What scrolling couldn't take up slides with the bars instead of jumping. */
function slide(content: HTMLElement, moved: number) {
  if (Math.abs(moved) < 1 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  content.animate([{ transform: `translateY(${-moved}px)` }, { transform: "none" }], { duration: SLIDE_MS, easing: "ease-out" });
}

export function useViewerBars({ scroller, content, bars, full, frame, frozen, onEscape }: {
  scroller: RefObject<HTMLElement | null>;
  content: RefObject<HTMLElement | null>;
  bars: RefObject<HTMLElement | null>;
  full: boolean;
  /** What is open is a web page in a frame that reports to `useViewerBars`. */
  frame: boolean;
  /** A picture is being taken, which scrolls the page by itself. */
  frozen: boolean;
  onEscape: () => void;
}) {
  const [{ shown, note }, setBars] = useState<Bars>({ shown: true, note: true, turned: 0 });
  const now = useRef<Bars>({ shown: true, note: true, turned: 0 });
  const [height, setHeight] = useState(0);
  const [rest, setRest] = useState(0);
  // Null until the page has reported; `ready` once it stands where it will stay.
  const [tall, setTall] = useState<boolean | null>(null);
  const [ready, setReady] = useState(!frame);
  // A page that says nothing: its own rules stop our script, or a link took the frame to another site.
  const [silent, setSilent] = useState(false);
  const live = useRef({ full, frozen, onEscape, pad: 0, room: { pad: 0, cover: 0 } });
  useLayoutEffect(() => { Object.assign(live.current, { full, frozen, onEscape }); });

  const change = useCallback((next: Bars) => {
    const was = now.current;
    now.current = next;
    if (was.shown !== next.shown || was.note !== next.note) setBars(next);
  }, []);
  /** Not while one of their menus is open, which would go with them. */
  const hide = useCallback(() => {
    if (!hasOpenMenu(bars)) change({ ...now.current, shown: false });
  }, [bars, change]);
  const show = useCallback((atTop = false) => {
    if (!now.current.shown || atTop) change({ ...now.current, shown: true, note: atTop });
  }, [change]);

  // Full screen opens on the page alone; leaving it brings the bars back.
  const wasFull = useRef(full);
  useLayoutEffect(() => {
    if (wasFull.current === full) return;
    wasFull.current = full;
    change(full ? { ...now.current, shown: false } : { ...now.current, shown: true, note: false });
  }, [full, change]);

  useLayoutEffect(() => {
    const el = bars.current;
    if (!el) return;
    const measure = () => {
      setHeight(el.offsetHeight);
      if (now.current.note) setRest(el.offsetHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [bars]);

  const room = barsRoom({ full, framed: frame, tall: !!tall, shown, atTop: note || silent, rest, height });
  const settled = useRef<{ pad: number; tall: boolean | null } | null>(null);
  useLayoutEffect(() => {
    const outer = scroller.current;
    if (!outer || !rest) return;
    const was = settled.current;
    settled.current = { pad: room.scroller, tall };
    live.current.pad = room.scroller;
    if (was?.pad === room.scroller) return;
    const moved = setRoom(outer, room.scroller, was?.pad ?? 0);
    if (was && was.tall === tall && content.current) slide(content.current, moved);
  }, [scroller, content, room.scroller, rest, tall]);

  useLayoutEffect(() => {
    live.current.room = { pad: room.frame, cover: room.cover };
    if (frame && !frozen) tellFrame(scroller.current, live.current.room);
  }, [scroller, frame, frozen, room.frame, room.cover]);

  useEffect(() => {
    const outer = scroller.current;
    if (!outer) return;
    const moved = (place: Place) => {
      if (live.current.frozen) return;
      const next = nextBars(now.current, place, live.current.full);
      if (now.current.shown && !next.shown) hide();
      else change(next);
    };
    const reach = (what: Reach) => {
      if (what === "escape") live.current.onEscape();
      else if (what === "ask") show();
      else if (!live.current.full) return;
      else if (what === "edge") show();
      else hide();
    };
    const onScroll = () => {
      const y = Math.min(Math.max(0, outer.scrollTop), outer.scrollHeight - outer.clientHeight);
      moved({ y: y - live.current.pad, top: y <= 1, room: y < live.current.pad });
    };
    const onMessage = (event: MessageEvent) => {
      const page = outer.querySelector("iframe")?.contentWindow;
      if (!page || event.source !== page) return;
      const data = event.data as { type?: unknown; y?: unknown; inner?: unknown; pad?: unknown; tall?: unknown; what?: unknown } | null;
      if (data?.type === REACH_MESSAGE) reach(data.what as Reach);
      if (data?.type !== SCROLL_MESSAGE || typeof data.y !== "number" || typeof data.pad !== "number") return;
      heard = true;
      setSilent(false);
      if (live.current.frozen) return;
      const inner = typeof data.inner === "number" ? data.inner : 0;
      setTall(data.tall === true);
      moved(framePlace({ y: data.y, pad: data.pad, inner }));
      // A page that has just loaded doesn't have its room yet.
      if (data.pad !== live.current.room.pad) tellFrame(outer, live.current.room);
      else if ((data.tall === true) === (data.pad > 0) || live.current.full) setReady(true);
    };
    // Our script answers this; a page without it can't move the bars, so they stay.
    let heard = false;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const onLoad = () => {
      heard = false;
      tellFrame(outer, live.current.room);
      clearTimeout(waiting);
      waiting = setTimeout(() => {
        if (heard) return;
        setTall(false);
        setSilent(true);
        setReady(true);
        if (!live.current.full) show();
      }, 400);
    };
    const stopReach = watchReach(outer, reach);
    outer.addEventListener("scroll", onScroll, { passive: true });
    if (frame) outer.addEventListener("load", onLoad, true);
    window.addEventListener("message", onMessage);
    return () => {
      clearTimeout(waiting);
      stopReach();
      outer.removeEventListener("scroll", onScroll);
      outer.removeEventListener("load", onLoad, true);
      window.removeEventListener("message", onMessage);
    };
  }, [scroller, frame, change, hide, show]);

  return { shown, note, ready, silent, hide, show };
}
