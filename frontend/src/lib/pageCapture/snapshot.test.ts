import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Window } from "happy-dom";
import { capturePage } from "./snapshot";
import { CAPTURE_LISTENER, CAPTURE_REQUEST } from "./listener";

test("a page's const parent cannot intercept the picture request or its reply", async () => {
  open("", "", "<p>Visible text</p>");
  const replies: { snapshot?: { html: string } }[] = [];
  const viewer = { postMessage: (message: object) => replies.push(message) };
  let receive!: (event: object) => void;
  const frame = { parent: viewer, addEventListener: (_: string, fn: typeof receive) => { receive = fn; } };
  // Execute both injected scripts in a page with the same top-level declarations.
  const run = (script: string) => new Function("window", "__name", `const parent = p => p, close = null, name = 'test', addEventListener = null;\n${script}`)(frame, (fn: unknown) => fn);
  run(CAPTURE_LISTENER.replace(/<\/?script>/g, ""));
  let capture: Promise<unknown> | undefined;
  document.documentElement.append = (script) => { capture = run(`return ${(script as Node).textContent}`); };
  const data = { type: CAPTURE_REQUEST, id: "picture", prefix: "p-", source: capturePage.toString() };
  receive({ source: {}, data });
  assert.equal(capture, undefined);
  receive({ source: viewer, data });
  await capture;
  assert.match(replies.at(-1)?.snapshot?.html ?? "", /Visible text/);
});

const GLOBALS = ["document", "getComputedStyle", "innerHeight", "innerWidth", "XMLSerializer", "Element", "HTMLElement", "SVGElement", "HTMLImageElement",
  "HTMLVideoElement", "HTMLCanvasElement", "HTMLInputElement", "HTMLOptionElement", "HTMLTextAreaElement", "HTMLSlotElement", "requestAnimationFrame"];
const saved = GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
afterEach(() => {
  for (const [name, was] of saved) {
    if (was) Object.defineProperty(globalThis, name, was);
    else Reflect.deleteProperty(globalThis, name);
  }
});

/** happy-dom has no layout: a box is `data-h` tall (or its min-height), around `data-content` or its tallest child. */
function open(html: string, body: string, content: string) {
  const window = new Window({ width: 390, height: 844 });
  window.document.write(`<html style="${html}" data-h="844"><body style="${body}" data-h="844">${content}</body></html>`);
  type Box = { getAttribute(name: string): string | null; style?: { minHeight: string }; children: Iterable<Box>; clientHeight: number };
  const define = (name: string, get: (this: Box) => number) => Object.defineProperty(window.Element.prototype, name, { configurable: true, get });
  for (const name of ["clientHeight", "scrollHeight", "clientWidth", "scrollWidth"]) Reflect.deleteProperty(window.HTMLElement.prototype, name);
  define("clientWidth", () => 390);
  define("scrollWidth", () => 390);
  define("clientHeight", function () { return Math.max(Number(this.getAttribute("data-h")), parseFloat(this.style?.minHeight || "0") || 0); });
  define("scrollHeight", function () {
    return Math.max(this.clientHeight, Number(this.getAttribute("data-content")), ...Array.from(this.children, (child) => child.clientHeight));
  });
  // A browser lists every property; happy-dom only the ones somebody set.
  const listed: Record<string, string> = { "overflow-x": "visible", "overflow-y": "visible", height: "auto", "min-height": "auto", "break-inside": "auto", "font-family": "serif" };
  const computed = (el: never, pseudo?: string) => new Proxy(window.getComputedStyle(el), {
    get(style, key) {
      if (key === Symbol.iterator) return Object.keys(listed)[Symbol.iterator].bind(Object.keys(listed));
      if (key === "getPropertyValue") return (name: string) => (pseudo ? "" : style.getPropertyValue(name)) || listed[name] || "";
      const value = Reflect.get(style, key, style);
      return key === "overflowY" ? value || "visible" : value;
    },
  });
  for (const name of GLOBALS) {
    const value = name === "getComputedStyle" ? computed
      : name === "requestAnimationFrame" ? (draw: () => void) => setTimeout(draw, 0)
      : (window as unknown as Record<string, unknown>)[name];
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
}

/** Whether each copied box, outermost first, still cuts off what doesn't fit, and how tall it was made. */
async function boxes() {
  const { html, css, height } = (await capturePage({ prefix: "p-" }))!;
  const rules = new Map(css.split("\n").map((rule) => [/^\.([\w-]+)\{/.exec(rule)?.[1], rule]));
  const list = Array.from(html.matchAll(/class="capture ([\w-]+)"/g), ([, name]) => {
    const rule = rules.get(name) ?? "";
    return { clips: /.*overflow[-xy]*:(\w+)/s.exec(rule)?.[1] === "hidden", height: Number(/min-height:([\d.]+)px/.exec(rule)?.[1] ?? 0) };
  });
  return { height, list };
}

// Written out, because happy-dom doesn't expand `overflow`.
const LOCKED = "height:844px;overflow-x:hidden;overflow-y:hidden";
const PANEL = '<main style="overflow-y:auto" data-h="844" data-content="1415">steps</main>';

test("a page locked to the window comes out whole when a panel inside it scrolls", async () => {
  open(LOCKED, LOCKED, PANEL);
  const { height, list: [page, body, main] } = await boxes();
  assert.equal(height, 1415);
  assert.equal(page.clips, false, "html must not cut the page at the window's height");
  assert.equal(body.height, 1415);
  assert.equal(main.height, 1415);
});

test("a body that scrolls inside a locked page comes out whole", async () => {
  open(LOCKED, "height:844px;overflow-y:auto", '<div data-h="1415">steps</div>');
  const { height, list: [page, body] } = await boxes();
  assert.equal(height, 1415);
  assert.equal(page.clips, false);
  assert.equal(body.height, 1415);
});

test("a window-high body whose overflow is the window's doesn't cut the page", async () => {
  open("height:844px", "height:844px;overflow-y:auto", '<div data-h="1415">steps</div>');
  const { height, list: [, body] } = await boxes();
  assert.equal(height, 1415);
  assert.equal(body.clips, false);
});

for (const [where, html, body, content, scroller] of [
  ["the page", "", "", '<div data-h="3000"><p>late</p></div>', "html"],
  ["a panel", LOCKED, LOCKED, '<main style="overflow-y:auto" data-h="844"><p>late</p></main>', "main"],
] as const) {
  test(`a part drawn only once ${where} is scrolled to it is in the copy, and the page is put back`, async () => {
    open(html, body, content);
    const el = document.querySelector(scroller)!;
    el.setAttribute("data-content", "3000");
    const part = document.querySelector("p")!;
    part.textContent = "";
    el.scrollTop = 40;
    // happy-dom sends no scroll events. The part sits 2,500 px down a window 844 px high.
    el.scrollTo = ((to: ScrollToOptions) => {
      el.scrollTop = Math.min(to.top!, 3000 - 844);
      if (el.scrollTop + 844 > 2500) part.textContent = "drawn";
    }) as typeof el.scrollTo;
    const copy = (await capturePage({ prefix: "p-" }))!;
    assert.match(copy.html, /drawn/);
    assert.equal(el.scrollTop, 40);
  });
}

test("the page's font is copied even when Safari calls it the default", async () => {
  // Like Safari, happy-dom gives the page and the reset box the same font.
  open("", "", "<p>text</p>");
  const { css } = (await capturePage({ prefix: "p-" }))!;
  const rules = css.split("\n").filter((rule) => /^\.p-c\d+\{/.test(rule));
  assert.ok(rules.length > 0);
  for (const rule of rules) assert.match(rule, /font-family:/);
});

test("a group kept whole across columns stays whole in the copy", async () => {
  open("", "", '<div style="break-inside:avoid">System</div>');
  assert.match((await capturePage({ prefix: "p-" }))!.css, /break-inside:avoid/);
});

test("an upload the page is still waiting for is in the copy, and one it never gets counts as missing", async () => {
  open("", "", '<img data-pg-src="/api/chat/uploads/ma_1"><img data-pg-src="/api/chat/uploads/ma_2">');
  const [late] = document.querySelectorAll("img");
  Object.defineProperty(late, "naturalWidth", { value: 5 });
  setTimeout(() => { late.src = "data:image/png;base64,AAAA"; }, 100);
  const { html, missing } = (await capturePage({ prefix: "p-" }))!;
  assert.match(html, /src="data:image\/png;base64,AAAA"/);
  assert.equal(missing, 1);
});

test("a key in a secret field, and an account password, are copied as dots", async () => {
  open("", "", '<input type="text" data-secret-field="" value="sk-sample"><input type="password" value="sample-pass"><input type="text" value="shown">');
  const { html } = (await capturePage({ prefix: "p-" }))!;
  assert.doesNotMatch(html, /sk-sample|sample-pass/);
  assert.match(html, /value="•{9}"/);
  assert.match(html, /value="shown"/);
});
