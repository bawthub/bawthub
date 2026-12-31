// TASK-4620: on a real page, a finger or mouse on the picture lands where it
// looks like it does, on just the check in the chat and on the whole page in full
// screen, and the chat still scrolls.
// Run: node scripts/browser-checks/run.mjs page-handoff
import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { PageInput } from "@/lib/pageHandoff";
import type { ToolActivityCall } from "./activity/agentActivity";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import type { MessageAttachment } from "./messageTypes";

type Point = [x: number, y: number];
const page = window as unknown as Window & {
  __tap: (x: number, y: number) => Promise<void>;
  __finger: (points: Point[]) => Promise<void>;
  __shot: (label: string) => Promise<void>;
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what: () => unknown) => { for (let i = 0; i < 60 && !what(); i++) await wait(50); };

const WIDTH = 480, HEIGHT = 800;
const BOX = { x: 60, y: 300, size: 34 };
const RAIL = { x: 60, y: 420, width: 270 };
/** Around both, as llm-bawt's `check_spot` says it. */
const CHECK = { x: 40 / WIDTH, y: 280 / HEIGHT, width: 340 / WIDTH, height: 180 / HEIGHT, shape: 340 / 180 };

/** A made-up site with a checkbox and a slider, drawn as the browser would picture it. */
class FakeSite {
  checked = false;
  slid = 0;
  typed = "";
  holding = false;
  seen: PageInput[] = [];
  say: (message: object) => void = () => {};

  picture(): string {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [WIDTH, HEIGHT];
    const g = canvas.getContext("2d")!;
    const text = (words: string, y: number, size: number, color = "#222", x = 60) => { g.fillStyle = color; g.font = `${size}px sans-serif`; g.fillText(words, x, y); };
    g.fillStyle = "#fff"; g.fillRect(0, 0, WIDTH, HEIGHT);
    text("One more step", 180, 34);
    text("Show us you’re human to see your order.", 225, 19, "#555");
    g.strokeStyle = "#888"; g.lineWidth = 2; g.strokeRect(BOX.x, BOX.y, BOX.size, BOX.size);
    if (this.checked) text("✓", BOX.y + 28, 30, "#0a7d38", BOX.x + 5);
    text("I’m not a robot", BOX.y + 25, 22, "#222", 110);
    text("Slide to finish the picture", RAIL.y - 28, 18, "#555");
    g.fillStyle = "#e4e7ec"; g.fillRect(RAIL.x, RAIL.y, RAIL.width, 10);
    g.fillStyle = "#1a66ff"; g.beginPath(); g.arc(RAIL.x + this.slid * RAIL.width, RAIL.y + 5, 18, 0, 7); g.fill();
    g.strokeRect(60, 560, 360, 46); text(this.typed, 591, 22, "#222", 72);
    return canvas.toDataURL("image/jpeg", 0.8).split(",")[1];
  }
  show(more: object = {}) { this.say({ type: "view", picture: this.picture(), note: null, stuck: false, check: CHECK, ...more }); }
  take(events: PageInput[]) {
    for (const event of events) {
      this.seen.push(event);
      if (event.type === "text") this.typed += event.text;
      if (event.type === "key" && event.key === "Backspace") this.typed = this.typed.slice(0, -1);
      if (!("x" in event)) continue;
      const [x, y] = [event.x * WIDTH, event.y * HEIGHT];
      if (event.type === "down") {
        if (x >= BOX.x && x <= BOX.x + BOX.size && y >= BOX.y && y <= BOX.y + BOX.size) this.checked = !this.checked;
        this.holding = Math.hypot(x - RAIL.x - this.slid * RAIL.width, y - RAIL.y - 5) <= 20;
      }
      if (event.type === "move" && this.holding) this.slid = Math.min(1, Math.max(0, (x - RAIL.x) / RAIL.width));
      if (event.type === "up") this.holding = false;
    }
    this.show();
  }
}

const call = (id: string, still: string): ToolActivityCall => ({
  key: id, toolUseId: id, turnId: "page-fixture", messageId: "page-fixture", createdAt: new Date().toISOString(), index: 1, iteration: 1,
  name: "mcp__bawthub__web_browse", arguments: { action: "handoff", text: "read when your order arrives" }, status: "completed",
  attachments: [{ assetId: "still", kind: "image", mimeType: "image/jpeg", width: WIDTH, height: HEIGHT, urls: { original: still, preview: still, thumb: still } } as MessageAttachment],
  result: [{ type: "text", text: JSON.stringify({ untrusted_content: true, data: JSON.stringify({
    title: "One more step", handoff: { id, site: "a-shop-with-a-long-name.example", why: "show your delivery date", until: Date.now() / 1000 + 600, url: "https://shop.example/", check: CHECK } }) }) }],
});

export async function verifyPageHandoff() {
  const checks: Record<string, boolean> = {};
  const site = new FakeSite();
  const real = { fetch: window.fetch, EventSource: window.EventSource, WebSocket: window.WebSocket };
  const handed = (url: string | URL) => String(url).includes("/api/page-handoffs/");
  // Over HTTP/1.1 the page tries a socket first.
  window.WebSocket = new Proxy(real.WebSocket, { construct(Socket, [url, protocols]: [string, string[]?]) {
    if (handed(url)) throw new Error("not in this check");
    return new Socket(url, protocols);
  } });
  class Stream {
    readyState = 1;
    addEventListener(_type: string, listener: (event: { data: string }) => void) {
      site.say = (message) => listener({ data: JSON.stringify(message) });
      setTimeout(() => { site.say({ type: "state", state: "waiting" }); site.show(); }, 50);
    }
    close() { this.readyState = 2; }
  }
  window.EventSource = new Proxy(real.EventSource, { construct: (Source, [url]: [string]) => handed(url) ? new Stream() : new Source(url) });
  window.fetch = async (input, init) => {
    if (!handed(input instanceof Request ? input.url : input)) return real.fetch(input, init);
    site.take((JSON.parse(String(init!.body)) as { events: PageInput[] }).events);
    return Response.json({ ok: true });
  };
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;z-index:40;overflow-y:auto;background:#0b1020;padding:60px 12px;color:#e5edf8";
  document.body.append(host);
  const root = createRoot(host);
  const picture = () => document.querySelector<HTMLImageElement>('img[alt^="The page, live"]')!;
  /** A place on the made-up site, on this screen. */
  const spot = (x: number, y: number): Point => {
    const box = picture().getBoundingClientRect();
    return [box.left + (x / WIDTH) * box.width, box.top + (y / HEIGHT) * box.height];
  };
  const box = () => spot(BOX.x + BOX.size / 2, BOX.y + BOX.size / 2);
  const slide = async (to: number) => {
    const y = RAIL.y + 5;
    const [from, end] = [RAIL.x + site.slid * RAIL.width, RAIL.x + to * RAIL.width];
    await page.__finger(Array.from({ length: 9 }, (_, i) => spot(from + ((end - from) * i) / 8, y)));
    await until(() => Math.abs(site.slid - to) < 0.02 && !site.holding);
    return Math.abs(site.slid - to) < 0.02 && !site.holding;
  };
  const press = (label: string) => [...document.querySelectorAll("button")].find((el) => el.textContent === label || el.getAttribute("aria-label") === label)!.click();
  const live = async () => { await until(() => picture()?.src.startsWith("data:") && picture().complete && picture().naturalWidth); await wait(150); };
  /** The chat glides on after a finger lifts, a step a frame, and past a new scrollTop: slowly on a busy machine. */
  const atRest = async () => {
    for (let last = -1, same = 0; same < 8; last = host.scrollTop) {
      await new Promise(requestAnimationFrame);
      await wait(50);
      same = host.scrollTop === last ? same + 1 : 0;
    }
  };
  const keepsShape = () => { const { width, height } = picture().getBoundingClientRect(); return Math.abs(width / height - WIDTH / HEIGHT) < 0.01; };
  try {
    root.render(
      <MemoryRouter><QueryClientProvider client={new QueryClient()}>
        <p className="mb-3 text-body">I’ll check the delivery date.</p>
        <ClaudeToolCallCard call={call("a".repeat(32), `data:image/jpeg;base64,${site.picture()}`)} defaultExpanded={false} groupViewLevel="minimal" />
        <p className="mt-3 text-body">I’m waiting for the shop’s check.</p>
        <div style={{ height: 1500 }} />
      </QueryClientProvider></MemoryRouter>);
    await until(() => picture());
    const card = () => host.querySelector(".tool-card")!.getBoundingClientRect();
    const atFirst = card().height;
    await live();
    await page.__shot("card");
    const strip = picture().parentElement!.getBoundingClientRect();
    const phone = matchMedia("(pointer: coarse)").matches;
    checks["a phone is a touch screen here"] = phone === window.innerWidth < 500;
    checks["the check fits the card and keeps the page's shape"] = keepsShape() && strip.right <= card().right && host.scrollWidth <= host.clientWidth;
    checks["it is shown at about its own size"] = strip.width / 340 > 0.85 && strip.width / 340 < 1.25;
    checks["the card leaves most of a phone's screen to the chat"] = card().height < 360;
    checks["the live picture takes the still one's room"] = Math.abs(card().height - atFirst) < 1;

    await page.__finger([box()]);
    await until(() => site.checked);
    checks["a finger's tap ticks the box"] = site.checked;
    checks["a finger drags the slider"] = await slide(0.6);
    const [before, top] = [site.seen.length, host.scrollTop];
    const [x, y] = spot(300, 390);
    await page.__finger(Array.from({ length: 12 }, (_, i): Point => [x, y - i * 14]));
    await until(() => host.scrollTop > top + 60);
    await atRest();
    checks["dragging up over the picture scrolls the chat and presses nothing"] = host.scrollTop > top + 60 && site.seen.length === before;
    host.scrollTop = 0;
    await atRest();
    await page.__tap(...box());
    await until(() => !site.checked);
    checks["a click unticks it"] = !site.checked;
    checks["a click takes the keyboard"] = document.activeElement instanceof HTMLInputElement;

    site.show({ check: null });
    await wait(150);
    checks["without the check's place a small picture is a button"] = !picture() && card().height < 340;
    await page.__shot("small");
    press("Full screen");
    await live();
    const label = phone ? "Open it in your browser" : "Open it on this computer";
    checks["only a phone gets a Keyboard button"] = phone === [...document.querySelectorAll("button")].some((el) => el.textContent === "Keyboard");
    checks["full screen keeps the picture's shape, inside the screen"] = keepsShape()
      && picture().getBoundingClientRect().bottom <= window.innerHeight + 1 && picture().getBoundingClientRect().right <= window.innerWidth + 1;
    await page.__finger([box()]);
    await until(() => site.checked);
    checks["a tap in full screen ticks the box"] = site.checked;
    checks["a finger drags the slider in full screen"] = await slide(0.2);
    await page.__shot("full");
    if (phone) {
      press("Keyboard");
      checks["Keyboard opens the phone's keyboard"] = document.activeElement instanceof HTMLInputElement;
    }
    press("Leave full screen");
    await wait(300);
    checks["full screen closes and the page goes on"] = !document.querySelector('[role="dialog"]');
    site.show({ stuck: true });
    await wait(150);
    checks["when the site refuses it, the page opens elsewhere"] = [...host.querySelectorAll("a")].some((el) => el.textContent === label);
    await page.__shot("stuck");
    site.say({ type: "state", state: "cleared" });
    await wait(150);
    checks["it says when the check is cleared, and the picture is gone"] = /Check cleared/.test(host.textContent!) && !host.querySelector("img");
    await page.__shot("cleared");
    return { ok: Object.values(checks).every(Boolean), checks };
  } finally {
    root.unmount();
    host.remove();
    Object.assign(window, real);
  }
}
