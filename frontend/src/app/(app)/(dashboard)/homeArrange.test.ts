import assert from "node:assert/strict";
import test from "node:test";
import { HOME_WIDGETS, readLayout, startingLayout, widgetOn } from "@/lib/homeWidgets";
import { type Band, type Box, dropAt, fillSides, homeBands, moveTo, neighbor, reorder } from "./homeArrange";

test("a Home that was never edited has no layout, and a broken one counts as none", () => {
  for (const saved of [null, undefined, "x", {}, { order: "bots" }, { order: [] }, { order: ["gone"] }]) assert.equal(readLayout(saved), null);
});

test("a saved layout keeps its order and widths, without unknown or repeated sections", () => {
  const order = ["quotas", "gone", "bots", "quotas", "tiles", "lookAt", "needsYou", "comingUp", "taskActivity"];
  assert.deepEqual(readLayout({ order, half: ["quotas", "gone"] }), {
    order: ["quotas", "bots", "tiles", "lookAt", "needsYou", "comingUp", "taskActivity"], half: ["quotas"], side: {},
  });
});

test("a section the layout has never seen goes after its usual neighbor, at its usual width", () => {
  const layout = readLayout({ order: ["quotas", "lookAt", "needsYou", "bots", "taskActivity"], half: [] });
  assert.deepEqual(layout, { order: ["quotas", "lookAt", "tiles", "needsYou", "comingUp", "bots", "taskActivity"], half: ["comingUp"], side: {} });
});

test("both starting layouts hold every section once", () => {
  for (const wide of [true, false]) {
    const layout = startingLayout(wide, (id) => widgetOn({}, id));
    assert.deepEqual([...layout.order].sort(), HOME_WIDGETS.map((widget) => widget.id).sort());
    assert.deepEqual(readLayout(layout), { ...layout, half: layout.order.filter((id) => layout.half.includes(id)) });
  }
});

test("app tiles can't be switched off", () => {
  assert.equal(widgetOn({ tiles: false }, "tiles"), true);
  assert.equal(widgetOn({ bots: false }, "bots"), false);
});

// A capital letter is a Full section.
const isHalf = (id: string) => id === id.toLowerCase();

test("a layout saved before columns deals its Halves left and right, afresh under each Full one", () => {
  assert.deepEqual(fillSides(["a", "b", "c", "D", "e", "F", "g", "h"], isHalf, {}), { a: "left", b: "right", c: "left", e: "left", g: "left", h: "right" });
});

test("a Half that has a column keeps it, and a new one joins the shorter", () => {
  assert.deepEqual(fillSides<string>(["a", "b", "c"], isHalf, { a: "right", b: "right", gone: "left" }), { a: "right", b: "right", c: "left", gone: "left" });
  assert.deepEqual(fillSides(["a", "c", "b"], isHalf, { a: "left", b: "right" }), { a: "left", b: "right", c: "left" });
});

test("a wide Home starts from its built-in columns, unless one of them would be empty", () => {
  const sides = (off: string[]) => startingLayout(true, (id) => widgetOn({}, id) && !off.includes(id)).side;
  assert.deepEqual([sides([]).lookAt, sides([]).needsYou, sides([]).quotas], ["left", "right", "right"]);
  assert.deepEqual(sides(["lookAt"]), {});
  assert.deepEqual(startingLayout(false, () => true).side, {});
});

test("a saved column survives a read; a broken one doesn't", () => {
  assert.deepEqual(readLayout({ order: ["quotas", "bots"], half: ["quotas"], side: { quotas: "right", bots: "up", gone: "left" } })?.side, { quotas: "right" });
  assert.deepEqual(readLayout({ order: ["quotas"], half: ["quotas"], side: null })?.side, {});
});

test("columns stack on their own, and a Full section starts fresh ones", () => {
  assert.deepEqual(homeBands(["a", "b", "c", "D", "e"], isHalf, { a: "left", b: "left", c: "right", e: "right" }),
    [{ left: ["a", "b"], right: ["c"] }, { full: "D" }, { left: [], right: ["e"] }]);
});

test("up and down stay in a Half's column, across Full sections", () => {
  const shown = ["a", "b", "c", "D", "e"], sides = { a: "left", b: "right", c: "left", e: "right" } as const;
  assert.deepEqual([neighbor(shown, isHalf, sides, "c", -1), neighbor(shown, isHalf, sides, "b", 1), neighbor(shown, isHalf, sides, "a", -1)], ["a", "D", undefined]);
  assert.equal(neighbor(shown, isHalf, sides, "D", 1), "e");
  assert.deepEqual(moveTo(shown, "a", 2), ["b", "c", "a", "D", "e"]);
});

test("hidden sections keep their places when the others move", () => {
  assert.deepEqual(reorder(["a", "hidden", "b", "c"], ["c", "a", "b"]), ["c", "hidden", "a", "b"]);
});

// Phone order T a b c M d; a and c on the left, b (tall) on the right, d alone under M. 12px between sections.
const at = (left: number, top: number, right: number, bottom: number): Box => ({ left, top, right, bottom });
const boxes = new Map([
  ["T", at(0, 0, 812, 100)],
  ["a", at(0, 112, 400, 212)], ["c", at(0, 224, 400, 274)], ["b", at(412, 112, 812, 412)],
  ["M", at(0, 424, 812, 524)],
  ["d", at(0, 536, 400, 636)],
]);
const bands: Band<string>[] = [{ full: "T" }, { left: ["a", "c"], right: ["b"] }, { full: "M" }, { left: ["d"], right: [] }];
const home = { shown: ["T", "a", "b", "c", "M", "d"], bands, boxes, bandBoxes: [at(0, 0, 812, 100), at(0, 112, 812, 412), at(0, 424, 812, 524), at(0, 536, 812, 636)], area: at(0, 0, 812, 636) };
const drop = (id: string, x: number, y: number) => {
  const { shown, side, mark } = dropAt(home, id, { x, y });
  return [shown.join(""), side, mark.left, mark.top + 2];
};

test("a Half lands in either column, beside only that column's sections", () => {
  assert.deepEqual(drop("d", 100, 150), ["TdabcM", "left", 0, 106]);
  assert.deepEqual(drop("d", 100, 400), ["TabcdM", "left", 0, 280]);
  assert.deepEqual(drop("d", 700, 400), ["TabdcM", "right", 412, 418]);
  assert.deepEqual(drop("a", 700, 600), ["TbcMad", "right", 412, 538]);
});

test("near a Full section a Half goes above or below it, and past the end it goes last", () => {
  assert.deepEqual(drop("d", 100, 10), ["dTabcM", "left", 0, -6]);
  assert.deepEqual(drop("d", 700, 90), ["TdabcM", "right", 412, 106]);
  assert.deepEqual(drop("a", 700, 900), ["TbcMda", "right", 412, 642]);
});

test("above columns at the top of Home a Half goes first in the one under the pointer", () => {
  const top = (shown: string[], count: number) => ({ shown, bands: bands.slice(1, 1 + count), boxes, bandBoxes: home.bandBoxes.slice(1, 1 + count), area: at(0, 112, 812, count > 1 ? 524 : 412) });
  for (const above of [top(["a", "b", "c"], 1), top(["a", "b", "c", "M"], 2)]) {
    for (const y of [107, 105, -300]) {
      const { shown, side, mark, band } = dropAt(above, "b", { x: 100, y });
      assert.deepEqual([shown.slice(0, 3).join(""), side, mark.top + 2, band], ["bac", "left", 106, 0], `y ${y}`);
      const across = dropAt(above, "c", { x: 700, y });
      assert.deepEqual([across.shown.slice(0, 3).join(""), across.side, across.mark.top + 2], ["acb", "right", 106], `y ${y}`);
    }
  }
});

test("a Full section goes across the page and pushes what is under the pointer below it", () => {
  const up = dropAt(home, "M", { x: 700, y: 200 });
  assert.deepEqual([up.shown.join(""), up.side, up.below.join(""), up.mark.left, up.mark.right], ["TaMbcd", null, "bcd", 0, 812]);
});

test("a narrow screen is one stack, whatever the width", () => {
  const stack = { ...home, shown: ["a", "c", "M"], bands: null, bandBoxes: [], area: at(0, 112, 812, 524) };
  const { shown, side, below } = dropAt(stack, "a", { x: 700, y: 500 });
  assert.deepEqual([shown, side, below], [["c", "M", "a"], null, []]);
});

test("let go where it already stands, a section keeps its place on a phone too", () => {
  assert.deepEqual(drop("c", 100, 250), ["TabcMd", "left", 0, 218]);
  assert.deepEqual(drop("b", 700, 130), ["TabcMd", "right", 412, 114]);
});
