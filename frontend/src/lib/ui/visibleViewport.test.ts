import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";

const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_3 like Mac OS X)";
let load = 0;

/** A fresh app launch: its own window, storage and module state. */
async function launch({ standalone = true } = {}) {
  const win = new Window({ url: "http://localhost/chat" });
  const vv = { width: 402, height: 812, offsetTop: 0, scale: 1 };
  Object.defineProperty(win, "visualViewport", { configurable: true, value: vv });
  Object.defineProperty(win.navigator, "userAgent", { configurable: true, value: PHONE });
  Object.assign(win.navigator, { standalone });
  Object.defineProperties(globalThis, Object.fromEntries(Object.entries({
    window: win, document: win.document, navigator: win.navigator, sessionStorage: win.sessionStorage, screen: { width: 402, height: 874 },
  }).map(([name, value]) => [name, { configurable: true, value }])));
  const box = win.document.createElement("textarea"); win.document.body.append(box);
  const page = async () => {
    const { readVisibleViewport } = await import(`./visibleViewport.ts?load=${++load}`) as typeof import("./visibleViewport");
    /** What iOS reports, and the height the app then uses. */
    return Object.assign((width: number, height: number, focused: boolean) => {
      if (focused) box.focus(); else box.blur();
      Object.defineProperty(win, "innerWidth", { configurable: true, value: width });
      Object.defineProperty(win.document.documentElement, "clientWidth", { configurable: true, value: width });
      Object.defineProperty(win, "innerHeight", { configurable: true, value: height });
      vv.height = height;
      return readVisibleViewport()!.height;
    }, { height: () => readVisibleViewport()!.height, offsetTop: () => readVisibleViewport()!.offsetTop });
  };
  return { win, vv, page };
}
const settle = (t: { mock: { timers: { tick(ms: number): void } } }) => t.mock.timers.tick(500);

test("an iPhone home-screen app keeps its box above the keyboard after turning, as on a fresh start", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const read = await (await launch()).page();
  assert.equal(read(402, 812, false), 812);
  assert.equal(read(402, 416, true), 416);
  settle(t);
  // Turned with the keyboard up: a half-updated size, the right one, then iOS loses the keyboard.
  assert.equal(read(402, 257, true), 257);
  assert.equal(read(874, 110, true), 110);
  assert.equal(read(874, 334, true), 110, "sideways");
  assert.equal(read(874, 402, false), 402, "closed sideways");
  assert.equal(read(874, 402, true), 402, "tapped, keyboard not up yet");
  assert.equal(read(874, 334, true), 110, "opened sideways");
  assert.equal(read(402, 812, false), 812);
  assert.equal(read(402, 744, true), 416, "upright again, only the bar counted");
  assert.equal(read(402, -62, true), 416, "upright again, whole screen counted");
});

test("sideways is recognised while iOS still gives the old innerWidth", async () => {
  const { win, vv, page } = await launch();
  const read = await page();
  read(402, 812, false); read(874, 402, false); read(402, 416, true);
  read(874, 334, true);
  Object.defineProperty(win, "innerWidth", { configurable: true, value: 402 });
  assert.equal(vv.height, 334);
  assert.equal(read.height(), 110);
});

test("a zoom a turn leaves behind on an unzoomed page is ignored, a real one is not", async () => {
  const { vv, page } = await launch();
  const read = await page();
  read(402, 812, false); read(874, 402, false); read(402, 416, true);
  Object.assign(vv, { width: 874, scale: 334 / 110 });
  assert.equal(read(874, 334, true), 110);
  Object.assign(vv, { width: 437, scale: 2 });
  assert.equal(read(874, 334, true), 334);
});

test("an offset with no room for it, left behind by a turn, is ignored", async () => {
  const { win, vv, page } = await launch();
  const read = await page();
  read(402, 416, true); vv.offsetTop = 76;
  assert.equal(read.offsetTop(), 0, "page and visible part are both 416 tall");
  Object.defineProperty(win, "innerHeight", { configurable: true, value: 812 });
  assert.equal(read.offsetTop(), 76, "a page behind the keyboard can really shift");
});

test("the correction survives a reload", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { page } = await launch();
  let read = await page();
  read(402, 812, false); read(402, 420, true); settle(t); read(874, 402, false);
  read = await page();
  read(402, 812, false);
  assert.equal(read(402, 744, true), 420);
});

test("turned before the keyboard was ever shown", async () => {
  const read = await (await launch()).page();
  assert.equal(read(402, 812, false), 812);
  assert.equal(read(874, 402, false), 402);
  assert.equal(read(874, 334, true), 110);
});

test("with nothing seen yet at this width, the usual keyboard height is used", async () => {
  const read = await (await launch()).page();
  read(874, 402, false); read(874, 110, true);
  assert.equal(read(402, 744, true), 416);
});

test("a quick switch to another app after a turn changes nothing: iOS still counts wrong", async () => {
  const { win, page } = await launch();
  const read = await page();
  const comeBack = () => win.document.dispatchEvent(new win.Event("visibilitychange"));
  read(402, 812, false); read(874, 402, false);
  assert.equal(read(874, 334, true), 110);
  read(874, 402, false); comeBack();
  assert.equal(read(874, 334, true), 110, "left with the keyboard down");
  assert.equal(read(874, 110, true), 110, "left by the icon, iOS counts right again");
  read(402, 812, false);
  assert.equal(read(402, 744, true), 416, "turned back");
});

test("coming back with the keyboard up, the bar iOS leaves out is counted", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { win, page } = await launch();
  const read = await page();
  read(402, 812, false); read(402, 420, true); settle(t);
  win.document.dispatchEvent(new win.Event("visibilitychange"));
  assert.equal(read(402, 488, true), 420, "never turned");
  settle(t);
  assert.equal(read(402, 440, true), 440, "a shorter keyboard");
  read(402, 812, false);
  assert.equal(read(402, 488, true), 488, "only until the field loses focus");
});

test("a height seen right after coming back is not remembered", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { win, page } = await launch();
  const read = await page();
  read(402, 812, false); read(874, 402, false); read(874, 334, true);
  win.document.dispatchEvent(new win.Event("visibilitychange"));
  assert.equal(read(874, 168, true), 168, "a keyboard 10px taller than usual, its bar uncounted");
  settle(t);
  read(874, 402, false);
  assert.equal(read(874, 334, true), 110);
});

test("a half-turned size is not kept as the height without a keyboard", async () => {
  const read = await (await launch()).page();
  read(402, 812, false); read(874, 812, false); read(874, 402, false);
  assert.equal(read(874, 334, true), 110);
});

test("a hardware keyboard's bar, and every other browser, are left as reported", async () => {
  let read = await (await launch()).page();
  read(402, 812, false);
  assert.equal(read(402, 744, true), 744);
  read(874, 402, false);
  assert.equal(read(874, 334, true), 334);

  read = await (await launch({ standalone: false })).page();
  read(402, 812, false); read(402, 416, true); read(874, 402, false);
  assert.equal(read(874, 334, true), 334);
});
