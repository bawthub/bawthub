import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("./home-clock.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

test("Home's sections never depend on :has(), which an iPhone doesn't recheck when one arrives late (TASK-4312)", () => {
  assert.doesNotMatch(css, /:has\(/);
});

test("on a narrow screen Home is one column in a fixed order, whichever sections are there", () => {
  const narrow = css.slice(0, css.indexOf("@container"));
  assert.match(narrow, /\.home-content-grid \{[^}]*display: flex;[^}]*flex-direction: column;/);
  const order = [...narrow.matchAll(/\.home-(?:content-grid__)?([\w-]+) \{ order: (\d)/g)]
    .sort((a, b) => Number(a[2]) - Number(b[2])).map((match) => match[1]);
  assert.deepEqual(order, ["agents", "needs", "comingup", "lookat", "tiles", "task-activity", "quotas"]);
});

test("the page and its styles go to two columns at the same width", () => {
  const page = readFileSync(new URL("./HomeClient.tsx", import.meta.url), "utf8");
  const wide = page.match(/const HOME_WIDE = (\d+);/)?.[1];
  const columns = css.slice(0, css.indexOf(".home-content-grid__columns { display: flex;"));
  assert.equal(columns.slice(columns.lastIndexOf("@container")).match(/min-width: (\d+)px/)?.[1], wide);
});
