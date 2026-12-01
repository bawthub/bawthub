import { randomUuid } from "@/lib/randomUuid";

/** Opt-in, dev-only geometry capture. Never changes layout or scroll position. */
export function submitViewportTraceEnabled(search: string, dev: boolean): boolean {
  return dev && new URLSearchParams(search).get("viewportTrace") === "1";
}

type Geometry = Record<string, number | boolean | null>;
export interface ViewportTraceSample {
  ms: number;
  events: string[];
  geometry: Geometry;
}

export class ViewportTraceBuffer {
  readonly samples: ViewportTraceSample[] = [];
  dropped = 0;
  private previous = "";

  constructor(private readonly limit = 240) {}

  record(ms: number, events: string[], geometry: Geometry): void {
    const signature = JSON.stringify(geometry);
    if (signature === this.previous && events.length === 0) return;
    this.previous = signature;
    if (this.samples.length >= this.limit) {
      this.dropped++;
      return;
    }
    this.samples.push({ ms: Math.round(ms), events: [...events], geometry: { ...geometry } });
  }
}

/** Capture only the focused pane, for three seconds after touch Send.
 * Upload geometry, never draft text, message content, or message identifiers.
 * No persistent preference, global console forwarding, or idle sampling.
 */
export function installSubmitViewportTrace(textarea: HTMLTextAreaElement | null): () => void {
  if (!submitViewportTraceEnabled(location.search, import.meta.env.DEV) || !textarea) return () => {};
  const stack = textarea.closest<HTMLElement>("[data-chat-bottom-stack]");
  const pane = stack?.parentElement;
  const scroller = pane?.querySelector<HTMLElement>('[aria-label="Conversation messages"]');
  const natural = scroller?.querySelector<HTMLElement>("[data-chat-natural-content]");
  const shell = pane?.closest<HTMLElement>(".app-page-background");
  if (!stack || !scroller || !natural) return () => {};

  let stopCapture: (() => void) | null = null;
  let remaining = 3;
  const onSubmit = () => {
    if (document.activeElement !== textarea || remaining <= 0) return;
    stopCapture?.();
    remaining--;
    const traceId = randomUuid();
    const started = performance.now();
    const startedAt = Date.now();
    const buffer = new ViewportTraceBuffer();
    const events = new Set<string>(["submit"]);
    const cleanups: (() => void)[] = [];
    const vv = window.visualViewport;
    let frame = 0;
    let timer = 0;
    let finished = false;
    // Follow one DOM identity across the capture, without exporting its ID.
    let anchor: HTMLElement | null = null;
    const rounded = (value: number | undefined) => value == null ? null : Math.round(value * 10) / 10;
    const sample = () => {
      if (finished) return;
      anchor ??= Array.from(scroller.querySelectorAll<HTMLElement>("[data-msg-id]")).at(-1) ?? null;
      const shellRect = shell?.getBoundingClientRect();
      const scrollRect = scroller.getBoundingClientRect();
      const stackRect = stack.getBoundingClientRect();
      buffer.record(performance.now() - started, [...events], {
        viewportHeight: rounded(vv?.height), viewportTop: rounded(vv?.offsetTop),
        viewportScale: rounded(vv?.scale), innerHeight: window.innerHeight, windowY: rounded(window.scrollY),
        shellTop: rounded(shellRect?.top), shellHeight: rounded(shellRect?.height),
        scrollTop: rounded(scroller.scrollTop), scrollHeight: scroller.scrollHeight,
        clientHeight: scroller.clientHeight, bodyTop: rounded(scrollRect.top),
        composerTop: rounded(stackRect.top), composerHeight: rounded(stackRect.height),
        naturalHeight: rounded(natural.getBoundingClientRect().height),
        topPadding: rounded(parseFloat(getComputedStyle(natural).paddingTop)),
        anchorTop: anchor?.isConnected ? rounded(anchor.getBoundingClientRect().top) : null,
        focused: document.activeElement === textarea,
      });
      events.clear();
    };
    const listen = (target: EventTarget | null, type: string, name = type) => {
      const handler = () => { events.add(name); };
      target?.addEventListener(type, handler, { passive: true });
      cleanups.push(() => target?.removeEventListener(type, handler));
    };
    listen(vv, "resize", "viewport-resize");
    listen(vv, "scroll", "viewport-scroll");
    listen(window, "resize", "window-resize");
    listen(window, "scroll", "window-scroll");
    listen(scroller, "scroll", "transcript-scroll");
    listen(scroller, "touchmove");
    listen(scroller, "wheel");
    listen(textarea, "blur");
    const observer = new ResizeObserver(() => events.add("content-resize"));
    observer.observe(scroller);
    observer.observe(natural);
    observer.observe(stack);
    cleanups.push(() => observer.disconnect());

    const finish = () => {
      if (finished) return;
      sample();
      finished = true;
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      cleanups.forEach(cleanup => cleanup());
      stopCapture = null;
      // Keep each entry below /api/clog's 8KB per-entry cap.
      // A stopped/backgrounded capture is bounded too.
      const entries = [];
      for (let i = 0; i < buffer.samples.length; i += 8) {
        entries.push({ ts: startedAt, level: "info", url: "/chat (viewport trace)",
          text: `[submit-viewport] ${JSON.stringify({ traceId, part: i / 8, dropped: buffer.dropped, samples: buffer.samples.slice(i, i + 8) })}` });
      }
      void fetch("/api/clog", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ua: navigator.userAgent, entries }),
      }).then(response => {
        console.info(`[submit-viewport] ${traceId}: ${response.ok ? "captured" : "upload failed"}, ${buffer.samples.length} samples`);
      }).catch(() => console.warn(`[submit-viewport] ${traceId}: upload failed`));
    };
    stopCapture = finish;
    const tick = () => {
      sample();
      if (performance.now() - started >= 3000) finish();
      else frame = requestAnimationFrame(tick);
    };
    // The first paint after Send sees the optimistic row, not the old tail.
    frame = requestAnimationFrame(tick);
    timer = window.setTimeout(finish, 3200);
  };
  window.addEventListener("bawthub:touch-message-submit", onSubmit);
  return () => {
    window.removeEventListener("bawthub:touch-message-submit", onSubmit);
    stopCapture?.();
  };
}
