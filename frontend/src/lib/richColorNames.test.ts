import assert from "node:assert/strict";
import test from "node:test";

import { cliPreviewColor, richColorHex } from "./richColorNames";

test("cliPreviewColor matches llm-bawt legible_hex for hex UI colors", () => {
  // Reference values from llm_bawt.bot_colors.legible_hex.
  assert.equal(cliPreviewColor(null, "#1a1a2e"), "#8383b9");
  assert.equal(cliPreviewColor(null, "#7c3aed"), "#894def");
  assert.equal(cliPreviewColor(null, "#0f766e"), "#53e9dd");
  assert.equal(cliPreviewColor(null, "#a0d8ef"), "#a0d8ef");
  assert.equal(cliPreviewColor(null, "#808080"), "#9e9e9e");
});

test("cliPreviewColor prefers a valid cli_color and falls back to green for unknown names", () => {
  assert.equal(cliPreviewColor("bright_cyan", "#1a1a2e"), richColorHex("bright_cyan"));
  assert.equal(cliPreviewColor("onyx", "rose"), "#008000");
  assert.equal(cliPreviewColor(null, "cyan"), richColorHex("cyan"));
});
