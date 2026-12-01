import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../../", import.meta.url);

test("the app shell and chat use system fonts without loading Satoshi", () => {
  const html = readFileSync(new URL("index.html", root), "utf8");
  const css = readFileSync(new URL("src/app/globals.css", root), "utf8");
  assert.match(html, /font-family: system-ui, sans-serif/);
  assert.match(css, /--font-ui: system-ui,/);
  assert.match(css, /\.chat-markdown\s*\{\s*font-family: var\(--font-ui\)/);
  assert.doesNotMatch(html + css, /satoshi/i);
  for (const variant of ["Variable", "VariableItalic"]) {
    for (const ext of ["eot", "ttf", "woff", "woff2"]) {
      for (const dir of ["public/fonts", "src/assets/fonts"]) {
        assert.equal(existsSync(new URL(`${dir}/Satoshi-${variant}.${ext}`, root)), false);
      }
    }
  }
});
