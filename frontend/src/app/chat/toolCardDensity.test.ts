import assert from "node:assert/strict";
import test from "node:test";
import { autoDensityForFamily, resolveToolCardDensity, toToolCardDensitySetting, toolDensityKey } from "./toolCardDensity";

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

test("TASK-3415: a tool's own Auto state beats its family and the default", () => {
  const auto = { default: "preview" as const, families: { tasks: "minimal" as const }, tools: { tasks_board: "expanded" as const } };
  assert.equal(resolveToolCardDensity("auto", auto, "tasks_board"), "expanded");
  assert.equal(resolveToolCardDensity("auto", auto, "mcp__bawthub__tasks_board"), "expanded");
  assert.equal(resolveToolCardDensity("auto", auto, "mcp__bawthub__tasks_create"), "minimal");
  assert.equal(resolveToolCardDensity("auto", { tools: { Bash: "minimal" as const } }, "Read"), "preview");
  // A fixed (non-Auto) setting still wins over everything.
  assert.equal(resolveToolCardDensity("preview", auto, "tasks_board"), "preview");
  assert.equal(toolDensityKey("  mcp__bawthub__tasks_board "), "tasks_board");
  assert.equal(toolDensityKey("   "), "");
});
