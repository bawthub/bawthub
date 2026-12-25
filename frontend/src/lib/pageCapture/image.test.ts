import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { copyImageDeferred } from "../clipboard";
import { imageScale, snapshotSvg } from "./image";

test("a page is drawn sharp when it fits, and scaled down instead of refused when it doesn't", () => {
  assert.equal(imageScale(1440, 900, 2), 2);
  assert.equal(imageScale(390, 5000, 3), 2);
  assert.equal(imageScale(1440, 900, 0.8), 1);
  for (const [width, height] of [[1440, 100_000], [390, 60_000], [20_000, 20_000]]) {
    const scale = imageScale(width, height, 2);
    assert.ok(scale < 1 && scale > 0);
    assert.ok(Math.max(width, height) * scale <= 32_768 && width * height * scale * scale <= 48_000_001);
  }
});

test("styles can't break out of the picture, and a shared font is included once", () => {
  const svg = snapshotSvg({
    html: "<div/>", css: '.a::before{content:"</style><b>&"}', fonts: ["@font-face{a}", "@font-face{a}"],
    width: 10, height: 20, pending: [], missing: 0,
  });
  assert.equal(svg.match(/@font-face/g)?.length, 1);
  assert.equal(svg.match(/<\/style>/g)?.length, 1);
  assert.ok(svg.includes("&lt;/style>&lt;b>&amp;"));
});

const saved = Object.fromEntries(["navigator", "document", "ClipboardItem"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
const set = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
afterEach(() => {
  for (const [name, was] of Object.entries(saved)) {
    if (was) Object.defineProperty(globalThis, name, was);
    else Reflect.deleteProperty(globalThis, name);
  }
});
class Item { constructor(public data: Record<string, Promise<Blob> | Blob>) {} }
const png = () => Promise.resolve(new Blob(["x"], { type: "image/png" }));

test("the clipboard write starts inside the click, before the picture exists", async () => {
  let writes = 0;
  set("ClipboardItem", Item);
  set("navigator", { clipboard: { write: async ([item]: Item[]) => { writes++; await item.data["image/png"]; } } });
  const copied = copyImageDeferred(png());
  assert.equal(writes, 1);
  assert.equal(await copied, "copied");
});

test("a browser without picture copying is told apart from a page that wasn't in front", async () => {
  set("navigator", {});
  assert.equal(await copyImageDeferred(png()), "unsupported");
  set("ClipboardItem", Item);
  set("navigator", { clipboard: { write: async () => { throw new Error("no"); } } });
  set("document", { hasFocus: () => false });
  assert.equal(await copyImageDeferred(png()), "refused");
  set("document", { hasFocus: () => true });
  assert.equal(await copyImageDeferred(png()), "unsupported");
  await assert.rejects(copyImageDeferred(Promise.reject(new Error("bad page"))), /bad page/);
});
