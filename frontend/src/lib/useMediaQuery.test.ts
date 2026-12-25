import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useMediaQuery } from "./useMediaQuery";

const g = globalThis as { window?: unknown };
afterEach(() => { delete g.window; });

const draw = (serverValue?: () => boolean) =>
  renderToStaticMarkup(createElement(() => createElement("b", null, String(useMediaQuery("(min-width: 640px)", serverValue)))));

test("without a window nothing matches, unless the caller says otherwise", () => {
  assert.equal(draw(), "<b>false</b>");
  assert.equal(draw(() => true), "<b>true</b>");
});

test("the first drawing already has the window's answer", () => {
  g.window = { matchMedia: (query: string) => ({ matches: query === "(min-width: 640px)" }) };
  assert.equal(draw(), "<b>true</b>");
});
