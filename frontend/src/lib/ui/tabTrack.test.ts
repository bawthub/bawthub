import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("TASK-2166 all tablists and segmented tab menus share a recessed track token", () => {
  const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\[role="tablist"\],\s*\.tab-menu-track\s*\{[^}]*background-color:\s*var\(--tab-track\)/);
  assert.match(css, /--tab-track:\s*rgba\(2,\s*6,\s*23,\s*0\.8\)/);
});
