import assert from "node:assert/strict";
import test from "node:test";
import { autoDensityForFamily, resolveToolCardDensity, toToolCardDensitySetting } from "./toolCardDensity";

test("a fixed density applies to every tool", () => {
  const auto = { default: "expanded" as const, families: { shell: "minimal" as const } };
  assert.equal(resolveToolCardDensity("minimal", auto, "Bash"), "minimal");
  assert.equal(resolveToolCardDensity("expanded", auto, "Read"), "expanded");
});

test("auto resolves each tool by its family, then the default, then Medium", () => {
  const auto = { default: "preview" as const, families: { shell: "expanded" as const, read: "minimal" as const } };
  assert.equal(resolveToolCardDensity("auto", auto, "Bash"), "expanded");
  assert.equal(resolveToolCardDensity("auto", auto, "Read"), "minimal");
  assert.equal(resolveToolCardDensity("auto", auto, "Grep"), "preview");
  assert.equal(resolveToolCardDensity("auto", {}, "Bash"), "preview");
  assert.equal(resolveToolCardDensity("auto", null, "mcp__playwright__browser_click"), "preview");
  assert.equal(resolveToolCardDensity("auto", { families: { browser: "minimal" } }, "mcp__playwright__browser_click"), "minimal");
});

test("bad stored values fall back safely", () => {
  assert.equal(toToolCardDensitySetting("nonsense"), "preview");
  assert.equal(toToolCardDensitySetting("auto"), "auto");
  assert.equal(autoDensityForFamily({ default: "huge" as never, families: { shell: 3 as never } }, "shell"), "preview");
});
