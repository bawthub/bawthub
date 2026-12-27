import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { copyImageDeferred } from "../clipboard";
import { drawWhole, imageScale, snapshotPictures, snapshotSvg, solidPixel } from "./image";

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

test("every picture in the copy gets one test cell below the page, and text that looks like one gets none", () => {
  const icon = "data:image/svg+xml;utf8,<svg a='&'/>";
  const copy = {
    html: '<div><img decoding="sync" src="data:image/webp;base64,AA" class="c"/><image href="data:image/svg+xml;utf8,&lt;svg a=\'&amp;\'/&gt;"/>&lt;img src="data:image/png;base64,TEXT"&gt;</div>',
    css: '.a{background-image:url("data:image/webp;base64,AA")}.b{mask-image:url("data:image/png;base64,BB")}',
  };
  const pictures = snapshotPictures(copy);
  assert.deepEqual(pictures, ["data:image/webp;base64,AA", icon, "data:image/png;base64,BB"]);
  const svg = snapshotSvg({ ...copy, fonts: [], width: 40, height: 100, pending: [], missing: 0 }, pictures.map((src) => ({ src })), 16);
  assert.equal(svg.match(/<div class="capture-test-/g)?.length, 3);
  assert.match(svg, /^<svg [^>]*height="132"/);
  assert.match(svg, /<foreignObject x="0" y="100" width="40" height="32">/);
  assert.match(svg, /\.capture-test-2\{position:absolute;left:0px;top:16px/);
});

test("a nearly empty picture is tested where it has something to see, at full size", () => {
  const data = new Uint8ClampedArray(300 * 200 * 4);
  assert.equal(solidPixel(data, 300), null);
  data[(120 * 300 + 250) * 4 + 3] = 1;
  const dot = solidPixel(data, 300);
  assert.deepEqual(dot, { x: 250, y: 120 });
  const page = { html: "", css: "", fonts: [], width: 40, height: 100, pending: [], missing: 0 };
  const picture = { src: "data:image/png;base64,AA", dot: { ...dot!, width: 300, height: 200 } };
  // The dot is in the middle of the cell, also when the cells are made bigger.
  assert.match(snapshotSvg(page, [picture], 16), /;mask:url\("[^"]+"\) -242.5px -112.5px\/300px 200px no-repeat/);
  assert.match(snapshotSvg(page, [picture], 32), /;mask:url\("[^"]+"\) -485px -225px\/600px 400px no-repeat/);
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

/** A browser that leaves the sheet's pictures out of its first `late` drawings of them. */
function lateBrowser(late: number) {
  let cellDraws = 0;
  const sheet = {} as HTMLImageElement;
  set("document", {
    createElement: () => {
      let showing = 0;
      return {
        getContext: () => ({
          clearRect: () => { showing = 0; },
          drawImage: (image: unknown) => { showing = image !== sheet || cellDraws++ >= late ? 255 : 0; },
          getImageData: (_x: number, _y: number, width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4).fill(showing) }),
        }),
      };
    },
  });
  return { sheet, ready: () => cellDraws > late };
}
const sheetOf = (count: number) => ({ width: 100, height: 50, cell: 16, pictures: Array.from({ length: count }, () => ({ src: "" })) });

test("the page is drawn again once its pictures show, however late that is", async () => {
  const { sheet, ready } = lateBrowser(4);
  const draws: boolean[] = [];
  assert.equal(await drawWhole(sheet, sheetOf(2), 1, () => draws.push(ready())), 0);
  assert.equal(draws[0], false);
  assert.equal(draws.at(-1), true);
});

test("a picture that never shows is counted, not copied as a blank", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const { sheet } = lateBrowser(Infinity);
  assert.equal(await drawWhole(sheet, sheetOf(3), 1, () => t.mock.timers.tick(2_000)), 3);
});
