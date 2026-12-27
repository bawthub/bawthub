import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RuntimeStatus } from "./RuntimeStatus";

test("a ready bot service needs no words", () => {
  const html = renderToStaticMarkup(createElement(RuntimeStatus, { runtime: { ready: true, backend: "claude-code", instance: null, detail: null } }));
  assert.equal(html, "");
});

test("unavailable bot service keeps actionable diagnostics in disclosure", () => {
  const html = renderToStaticMarkup(createElement(RuntimeStatus, { runtime: { ready: false, backend: "claude-code", instance: null, detail: "Bridge ping timed out" } }));
  assert.ok(html.includes("Troubleshooting details"));
  assert.ok(html.includes("Bridge ping timed out"));
  assert.ok(html.includes("./bootstrap.sh verify"));
});

test("the starter lineup path never counts presets as creations", () => {
  const html = renderToStaticMarkup(createElement(RuntimeStatus, { runtime: { ready: false, backend: "claude-code", instance: null, detail: null }, lineup: true }));
  assert.match(html, /your lineup can(&#x27;|')t be set up/);
  assert.ok(!/create/i.test(html));
});
