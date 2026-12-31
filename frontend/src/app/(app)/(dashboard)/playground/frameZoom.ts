/**
 * Two-finger zoom for a web page in the Playground viewer (TASK-5027). The page
 * is drawn bigger or smaller inside its frame, like a picture: its width, its
 * breakpoints and the screens inside it stay as they were. It zooms out until
 * all of it is in view.
 *
 * Sent into the frame as source text, so it must stay self-contained: no
 * values from imports, nothing from this module's scope.
 */
import type { Pinch } from "@/app/mockupTags/watchPinch";

/** `room`: what the viewer keeps clear above the page, which doesn't zoom. `changed`: the page went in or out of zoom, or its size did. */
export function frameZoom(limits: { min: number; max: number }, room: () => number, changed: () => void) {
  const page = document.documentElement;
  /** The page as it was laid out when the zoom began. `extra`: what reaches below its body. */
  type Base = { width: number; extra: number; window: number; undo: (() => void)[] };
  let base: Base | null = null;
  let zoom = 1;
  let grip: { zoom: number; x: number; y: number } | null = null;

  const height = () => document.body.offsetHeight + base!.extra;
  /** Past the window's edges only what is wider than it; narrower, it sits in the middle. */
  const inset = () => Math.max(0, (page.clientWidth - base!.width * zoom) / 2);
  /** Never a shorthand: giving one back would take the page's own longhands with it. */
  const set = (el: HTMLElement, name: string, value: string) => {
    const was = [el.style.getPropertyValue(name), el.style.getPropertyPriority(name)] as const;
    base!.undo.push(() => { if (was[0]) el.style.setProperty(name, ...was); else el.style.removeProperty(name); });
    el.style.setProperty(name, value, "important");
  };
  const draw = () => {
    if (!base) return;
    page.style.setProperty("height", `${room() + height() * zoom}px`, "important");
    document.body.style.setProperty("transform", `translateX(${inset()}px) scale(${zoom})`, "important");
  };
  const begin = () => {
    const { body } = document;
    const at = { x: window.scrollX, y: window.scrollY };
    const box = body.getBoundingClientRect();
    const [pageStyle, bodyStyle] = [getComputedStyle(page), getComputedStyle(body)];
    const { width, height: tall } = bodyStyle;
    const clipped = pageStyle.overflowY === "visible" || /hidden|clip/.test(bodyStyle.overflowY);
    const wasTall = body.offsetHeight;
    // What sticks to the window would stick in the wrong place on a scaled page, so it goes along with it.
    const stuck = Array.from(body.querySelectorAll<HTMLElement>("*")).filter((el) => {
      if (!el.style || getComputedStyle(el).position !== "sticky") return false;
      let up = el.parentElement;
      while (up && up !== body && getComputedStyle(up).overflowY === "visible") up = up.parentElement;
      return !up || up === body;
    });
    // A dialog over the window stays where the reader has it. A bar goes to its end of the page.
    const over = Array.from(body.querySelectorAll<HTMLElement>("*")).flatMap((el) => {
      if (!el.style || el.offsetParent) return [];
      const { position, top, left, width, height } = getComputedStyle(el);
      return position === "fixed" && el.offsetHeight > window.innerHeight / 2 ? [{ el, top: parseFloat(top), left: parseFloat(left), width, height }] : [];
    });
    base = { width: page.scrollWidth, extra: page.scrollHeight - room() - wasTall, window: window.innerWidth, undo: [] };
    for (const el of stuck) {
      set(el, "position", "relative");
      for (const side of ["top", "right", "bottom", "left"]) set(el, side, "auto");
    }
    for (const { el, top, left, width, height } of over) {
      set(el, "top", `${top - box.top - body.clientTop}px`);
      set(el, "left", `${left - box.left - body.clientLeft}px`);
      for (const side of ["right", "bottom"]) set(el, side, "auto");
      set(el, "width", width);
      set(el, "height", height);
    }
    set(page, "box-sizing", "border-box");
    set(page, "min-height", "0");
    set(page, "max-height", "none");
    for (const way of ["overflow-x", "overflow-y"]) {
      set(page, way, "auto");
      if (clipped) set(body, way, "visible");
    }
    set(page, "height", `${page.scrollHeight}px`);
    set(body, "width", width);
    set(body, "max-width", "none");
    set(body, "transition", "none");
    set(body, "transform-origin", `${-(box.left + at.x)}px ${-(box.top + at.y - room())}px`);
    set(body, "transform", "none");
    // A height taken from the window's or the page's own.
    set(page, "height", `${page.scrollHeight + 100}px`);
    if (body.offsetHeight !== wasTall) { set(body, "min-height", "0"); set(body, "height", tall); }
    // A panel at its end hands the swipe on to the zoomed page.
    const style = document.createElement("style");
    style.textContent = "*{overscroll-behavior:auto!important}";
    document.head.append(style);
    base.undo.push(() => style.remove());
    draw();
    window.scrollTo({ left: at.x, top: at.y, behavior: "instant" });
  };
  const finish = () => {
    if (!base) return;
    // The last change to a property first, so each ends as it began.
    for (const undo of base.undo.reverse()) undo();
    base = null;
    zoom = 1;
    grip = null;
  };
  /** Puts the page's point `x`, `y` at `left`, `top` in the window. */
  const move = (next: number, x: number, y: number, left: number, top: number) => {
    zoom = next;
    draw();
    window.scrollTo({ left: x * zoom + inset() - left, top: y * zoom + room() - top, behavior: "instant" });
  };
  const smallest = () => Math.max(limits.min, Math.min(1, page.clientWidth / base!.width, (window.innerHeight - room()) / height()));
  const reset = () => {
    if (!base) return;
    const x = (window.scrollX - inset()) / zoom;
    const y = (window.scrollY - room()) / zoom;
    finish();
    window.scrollTo({ left: x, top: Math.max(0, y + (window.scrollY || y > 0 ? room() : 0)), behavior: "instant" });
    changed();
  };
  window.addEventListener("resize", () => { if (base && window.innerWidth !== base.window) reset(); });

  return {
    /** 1 when the page is as it was made. */
    get value() { return zoom; },
    get on() { return base !== null; },
    draw,
    reset,
    pinch({ phase, x, y, dx, dy, ratio }: Pinch) {
      if (phase === "start") {
        if (!base) { begin(); changed(); }
        grip = { zoom, x: (x + window.scrollX - inset()) / zoom, y: (y + window.scrollY - room()) / zoom };
      } else if (phase === "move" && grip && base) {
        move(Math.min(limits.max, Math.max(smallest(), grip.zoom * ratio)), grip.x, grip.y, x + dx, y + dy);
        changed();
      } else if (phase === "end" && grip) {
        const { x: px, y: py } = grip;
        grip = null;
        // Close enough to its own size snaps back to it.
        if (Math.abs(zoom - 1) >= 0.05) return;
        const [left, top] = [px * zoom + inset() - window.scrollX, py * zoom + room() - window.scrollY];
        finish();
        window.scrollTo({ left: px - left, top: py + room() - top, behavior: "instant" });
        changed();
      }
    },
  };
}
