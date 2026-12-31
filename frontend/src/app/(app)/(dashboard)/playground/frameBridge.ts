/**
 * What runs inside a Playground web page's sandboxed frame so the viewer around
 * it can float its bars over the page (TASK-4145) and keep the reader's place.
 *
 * `watchReach`, `watchHistory`, `focusAfterPress` and `frameBridge` are sent into the frame as
 * source text, so each must stay self-contained: no imports, nothing from this module's scope.
 */
import type { Pinch } from "@/app/mockupTags/watchPinch";
import type { frameZoom } from "./frameZoom";

/** Something the reader did that isn't a scroll: asked for the bars, pulled at the top, tapped the page, or pressed Escape. */
export type Reach = "ask" | "pull" | "edge" | "page" | "escape";

/**
 * Tells the viewer when the reader reaches for the bars, which has to work on a
 * page too short to scroll. `ask`: a tap near the top. `pull`: pulling
 * down or wheeling up. `edge`: the mouse at the very top. `page`: any other
 * tap, or the mouse back from the top.
 * What the page uses for itself (its own buttons, a drag it handles) is left alone.
 */
export function watchReach(area: Window | HTMLElement, say: (what: Reach) => void): () => void {
  const NEAR = 48;
  const PULL = 32;
  const CONTROL = "a,button,input,select,textarea,label,summary,video,audio,canvas,[role=button],[onclick],[contenteditable]";
  const fromTop = (y: number) => y - ("getBoundingClientRect" in area ? area.getBoundingClientRect().top : 0);
  let press: { x: number; y: number } | null = null;
  let pull: number | null = null;
  let wheeled = 0;
  let atEdge = false;
  const handlers: Record<string, (event: never) => void> = {
    pointerdown: (event: PointerEvent) => { press = event.isPrimary ? { x: event.clientX, y: event.clientY } : null; },
    // The browser took it over as a scroll.
    pointercancel: () => { press = null; },
    pointerup: (event: PointerEvent) => {
      const from = press;
      press = null;
      if (!from || Math.hypot(event.clientX - from.x, event.clientY - from.y) > 10) return;
      const control = event.target instanceof Element && event.target.closest(CONTROL);
      say(fromTop(event.clientY) < NEAR && !control ? "ask" : "page");
    },
    pointermove: (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const top = fromTop(event.clientY);
      if (top <= 4 && !atEdge) { atEdge = true; say("edge"); }
      // Back on the page: the bars themselves cover anything nearer.
      else if (atEdge && top > 2 * NEAR) { atEdge = false; say("page"); }
    },
    touchstart: (event: TouchEvent) => {
      const own = event.target instanceof Element && getComputedStyle(event.target).touchAction === "none";
      pull = event.touches.length === 1 && !own ? event.touches[0]!.clientY : null;
    },
    touchmove: (event: TouchEvent) => {
      if (pull === null || event.defaultPrevented || event.touches.length !== 1) { pull = null; return; }
      if (event.touches[0]!.clientY - pull < PULL) return;
      pull = null;
      say("pull");
    },
    wheel: (event: WheelEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.deltaY > 0) { wheeled = 0; return; }
      wheeled -= event.deltaY;
      if (wheeled < PULL) return;
      wheeled = 0;
      say("pull");
    },
  };
  for (const [name, run] of Object.entries(handlers)) area.addEventListener(name, run as EventListener, { passive: true });
  return () => { for (const [name, run] of Object.entries(handlers)) area.removeEventListener(name, run as EventListener); };
}

/**
 * Steps a page adds to the browser's history take the reader's Back before the
 * viewer can see it, so such a Back is passed on as an Escape (TASK-4290).
 * Steps the page takes itself are not, nor is Forward. Every step carries its
 * number in its state, hidden from the page, so where a move lands tells which
 * way it went, and a step without one is new. Runs before the page's scripts,
 * so none of their steps is missed.
 */
export function watchHistory(back: () => void) {
  type Step = { bawthubStep: number; state: unknown };
  const raw = Object.getOwnPropertyDescriptor(History.prototype, "state")!.get!;
  const history = window.history;
  const push = history.pushState;
  const replace = history.replaceState;
  const here = (): Step | null => { const now = raw.call(history); return now && typeof now.bawthubStep === "number" ? now : null; };
  const number = (step: number) => replace.call(history, { bawthubStep: step, state: raw.call(history) }, "");
  let at = here()?.bawthubStep ?? 0;
  if (!here()) number(at);
  Object.defineProperty(history, "state", { configurable: true, get: () => here()?.state ?? null });
  history.pushState = function (state, title, url) { push.call(history, { bawthubStep: at + 1, state }, title, url); at += 1; };
  history.replaceState = function (state, title, url) { replace.call(history, { bawthubStep: at, state }, title, url); };
  // The page's own back button. Only a move that lands on one of its earlier
  // steps may claim the next landing; anything else would claim the reader's Back.
  let own = 0;
  const claim = (by: number) => {
    if (by >= 0 || at + by < 0) return;
    window.clearTimeout(own);
    own = window.setTimeout(() => { own = 0; }, 500);
  };
  const { back: goBack, go } = history;
  history.back = function () { claim(-1); goBack.call(history); };
  history.go = function (by) { claim(by ?? 0); go.call(history, by); };
  window.addEventListener("popstate", (event) => {
    const mine = own;
    window.clearTimeout(own);
    own = 0;
    const step = here();
    if (!step) { at += 1; number(at); return; }
    Object.defineProperty(event, "state", { value: step.state ?? null });
    const wentBack = step.bawthubStep < at;
    at = step.bawthubStep;
    if (wentBack && !mine) back();
  }, true);
}

/**
 * The first press on a page also gives its window focus, between the press and
 * its click. Many pages redraw themselves on `focus`, which replaces the button
 * being pressed, so the click never comes and the first tap is lost (TASK-4926).
 * A window focus during a press therefore waits until its click is done. Runs
 * before the page's scripts, so its listener is first.
 */
export function focusAfterPress() {
  let pressed = false;
  let held = false;
  let timer = 0;
  const done = () => {
    pressed = false;
    if (!held) return;
    held = false;
    window.dispatchEvent(new FocusEvent("focus"));
  };
  const doneIn = (wait: number) => { window.clearTimeout(timer); timer = window.setTimeout(done, wait); };
  window.addEventListener("pointerdown", () => { window.clearTimeout(timer); pressed = true; }, true);
  // On a touch screen the focus and the click come after this. A drag has no click.
  window.addEventListener("pointerup", () => doneIn(400), true);
  window.addEventListener("pointercancel", () => doneIn(0), true);
  window.addEventListener("click", () => { if (pressed) doneIn(0); }, true);
  window.addEventListener("focus", (event) => {
    if (event.target !== window || !pressed) return;
    event.stopImmediatePropagation();
    held = true;
  }, true);
  window.addEventListener("blur", (event) => { if (event.target === window) held = false; }, true);
}

export type FrameBridgeConfig = {
  /** Where the reader was, measured from the top of the page's own content. */
  x: number;
  y: number;
  /** The mockup states that were picked (`<bh-page>`), one per page. */
  picked: string[];
  report: string;
  bars: string;
  reach: string;
  screen: string;
  screenEscape: string;
  screenPinch: string;
  /** From the viewer: back to the page's own size. */
  fit: string;
  zoom: { min: number; max: number };
  capture: string;
  link: string;
};

/**
 * Reports the scroll position and restores it when a revision is swapped in,
 * with the mockup state that was picked. Turning a phone swaps the page too: a
 * mockup is drawn again for the new width (TASK-4276).
 *
 * The viewer's bars lie over the page. `pad` is room left for them above the
 * content, so nothing is covered at the top; changing it scrolls by the same
 * amount, so what the reader sees stays put. The bars scroll off with that room,
 * or stay over the top (`cover`); menus the page itself pins there keep below
 * them. A sticky one does so by itself in the room; a fixed one is moved here
 * with every scroll, because an answer from the viewer would come too late.
 */
export function frameBridge(
  config: FrameBridgeConfig,
  watchInner: (send: (top: number) => void, own: boolean) => void,
  watchReaching: (area: Window, say: (what: string) => void) => unknown,
  watchPinching: (send: (pinch: Pinch) => void) => void,
  zooming: typeof frameZoom,
) {
  const page = document.documentElement;
  const basePad = parseFloat(getComputedStyle(page).paddingTop) || 0;
  let pad = 0;
  let inner = 0;
  let queued = false;
  let sent = "";
  let covered = 0;
  type Own = [name: string, value: string, priority: string];
  let pinned: { el: HTMLElement; top: number; fixed: boolean; ownTop: Own; ownEasing: Own }[] = [];

  const viewer = (window as typeof window & { __bhViewer: Window }).__bhViewer;
  const jump = (left: number, top: number) => window.scrollTo({ left, top, behavior: "instant" });
  const restore = () => { if (config.x || config.y) jump(config.x, config.y + pad); };
  const picked = () => Array.from(document.querySelectorAll("[data-bh-state][aria-pressed=true]"), (el) => el.getAttribute("data-bh-state"));
  const scrollsWhole = () => {
    const own = getComputedStyle(page).overflowY;
    const overflow = own === "visible" && document.body ? getComputedStyle(document.body).overflowY : own;
    return page.scrollHeight - window.innerHeight > 1 && !/hidden|clip/.test(overflow);
  };
  // Zoomed, any page can scroll. For the viewer it stays what it was, or its bars would move and resize it.
  let whole = false;
  const report = () => {
    const range = page.scrollHeight - window.innerHeight;
    const message = {
      type: config.report, x: window.scrollX, inner, pad, picked: picked(), zoom: zoom.value,
      // A bounce past either end isn't the reader scrolling back.
      y: Math.min(Math.max(0, window.scrollY), Math.max(0, range)) - pad,
      tall: zoom.on ? whole : scrollsWhole(),
    };
    const text = JSON.stringify(message);
    if (text === sent) return;
    sent = text;
    viewer.postMessage(message, "*");
  };
  const soon = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; zoom.draw(); report(); });
  };

  const own = (el: HTMLElement, name: string): Own => [name, el.style.getPropertyValue(name), el.style.getPropertyPriority(name)];
  const giveBack = (el: HTMLElement, [name, value, priority]: Own) => {
    if (value) el.style.setProperty(name, value, priority);
    else el.style.removeProperty(name);
  };
  /** The page's own easing would trail behind the scroll, and give a wrong answer while it runs. */
  const stopEasing = (el: HTMLElement) => el.style.setProperty("transition-property", "none", "important");
  let held = -1;
  /** Puts what the page keeps at the top of the window right below the bars. */
  const hold = () => {
    const room = Math.max(0, pad - Math.max(0, window.scrollY));
    if (room === held) return;
    const following = held > covered;
    held = room;
    for (const { el, top, fixed, ownEasing } of pinned) {
      if (fixed && room > covered) stopEasing(el);
      else if (!following) giveBack(el, ownEasing);
      el.style.setProperty("top", `${top + (fixed ? Math.max(covered, room) : covered)}px`, "important");
      if (!fixed || room > covered || !following) continue;
      // It takes its last step at once, too, before its easing is back.
      void getComputedStyle(el).top;
      giveBack(el, ownEasing);
    }
  };
  /** Lets go of all of them; their easing is still off. */
  const letGo = () => {
    const before = pinned;
    pinned = [];
    for (const { el, ownTop } of before) { stopEasing(el); giveBack(el, ownTop); }
    return before;
  };
  const clear = (cover: number) => {
    const before = letGo();
    scan(cover, before);
    for (const { el, ownEasing } of before) giveBack(el, ownEasing);
    covered = cover;
    held = -1;
    page.style.scrollPaddingTop = cover ? `${cover}px` : "";
    hold();
  };
  const scan = (cover: number, before: typeof pinned) => {
    const reach = Math.max(cover, pad);
    // On a zoomed page nothing sticks to the window.
    if (!reach || !document.body || zoom.on) return;
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
      const style = getComputedStyle(el);
      const fixed = style.position === "fixed";
      if (!fixed && style.position !== "sticky") continue;
      const top = parseFloat(style.top);
      if (!(top < (fixed ? reach : cover)) || !el.style) continue;
      if (fixed) {
        // Held by something other than the window, or moved away by the page itself.
        if (Math.abs(el.getBoundingClientRect().top - (parseFloat(style.marginTop) || 0) - top) > 2) continue;
      } else {
        let up = el.parentElement;
        while (up && up !== document.body && up !== page && getComputedStyle(up).overflowY === "visible") up = up.parentElement;
        if (up && up !== document.body && up !== page) continue; // sticks inside a panel, not the window
      }
      const known = before.find((one) => one.el === el);
      pinned.push({ el, top, fixed, ownTop: known?.ownTop ?? own(el, "top"), ownEasing: known?.ownEasing ?? own(el, "transition-property") });
    }
  };
  const makeRoom = (next: number, cover: number) => {
    if (next !== pad) {
      const top = window.scrollY;
      const change = next - pad;
      pad = next;
      if (pad) page.style.setProperty("padding-top", `${basePad + pad}px`, "important");
      else page.style.removeProperty("padding-top");
      if (top > 0) jump(window.scrollX, Math.max(0, top + change));
    }
    clear(cover);
    zoom.draw();
    sent = "";
    report();
  };

  const zoom = zooming(config.zoom, () => pad, () => {
    if (!zoom.on) clear(covered);
    report();
  });
  const pinch = (to: Pinch) => {
    if (to.phase === "start" && !zoom.on) {
      whole = scrollsWhole();
      for (const { el, ownEasing } of letGo()) giveBack(el, ownEasing);
    }
    zoom.pinch(to);
  };
  // The browser's own zoom would take the viewer's bars with it.
  page.style.touchAction = "pan-x pan-y";
  watchPinching(pinch);

  const within = (top: number) => { inner = top; report(); };
  watchInner(within, false);
  watchReaching(window, (what) => viewer.postMessage({ type: config.reach, what }, "*"));
  const escape = () => viewer.postMessage({ type: config.reach, what: "escape" }, "*");
  window.addEventListener("keydown", (event) => { if (event.key === "Escape" && !event.defaultPrevented) escape(); });
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data) return;
    if (event.source === viewer) {
      if (data.type === config.bars && typeof data.pad === "number" && typeof data.cover === "number") makeRoom(data.pad, data.cover);
      // A picture of the page shows the page alone; the viewer asks for its room again afterwards.
      else if (data.type === config.capture) { zoom.reset(); makeRoom(0, 0); }
      else if (data.type === config.fit) zoom.reset();
    } else {
      const screen = Array.from(document.querySelectorAll("iframe")).find((frame) => frame.contentWindow === event.source);
      if (!screen) return;
      if (data.type === config.screen && typeof data.y === "number") within(data.y);
      else if (data.type === config.screenEscape) escape();
      else if (data.type === config.screenPinch) {
        // The screen is drawn at a scale of its own.
        const box = screen.getBoundingClientRect();
        const scale = box.width / (screen.offsetWidth || 1);
        pinch({ ...data.pinch, x: box.left + data.pinch.x * scale, y: box.top + data.pinch.y * scale });
      }
    }
  });
  // The sandbox can open neither the app nor a new tab, so the viewer follows links (TASK-4276).
  // On the window, so the page's own handlers and same-page jumps come first.
  window.addEventListener("click", (event) => {
    soon();
    if (event.defaultPrevented || event.button) return;
    const link = event.target instanceof Element && event.target.closest("a[href]");
    if (!link || link.hasAttribute("download")) return;
    let url: URL;
    try { url = new URL(link.getAttribute("href")!, document.baseURI); } catch { return; }
    if (!/^https?:$/.test(url.protocol)) return;
    event.preventDefault();
    viewer.postMessage({ type: config.link, href: url.href }, "*");
  });
  window.addEventListener("scroll", () => { report(); hold(); }, { passive: true });
  window.addEventListener("resize", soon);
  window.addEventListener("load", () => { restore(); report(); });
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(soon);
    observer.observe(page);
    if (document.body) observer.observe(document.body);
  }
  for (const name of config.picked) {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-bh-state]"))) {
      if (el.getAttribute("data-bh-state") === name && el.getAttribute("aria-pressed") === "false") el.click();
    }
  }
  restore();
  report();
}
