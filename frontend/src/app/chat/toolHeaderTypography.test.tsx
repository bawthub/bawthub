import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { MINIMUM_TEXT_SIZE_OPTIONS } from "@/lib/minimumTextSize";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { toolHeaderFontSize } from "./toolHeaderTypography";
import { call, markup } from "./toolResults/testRender";

const roles = { label: 13, body: 14, reading: 16, title: 18 } as const;

for (const minimum of MINIMUM_TEXT_SIZE_OPTIONS) {
  test(`floor${minimum}: every S/M/L/XL header is the next existing role above effective content`, () => {
    for (const base of ["11px", "12px", "13.5px", "15px"]) {
      const effective = Math.max(minimum, Number.parseFloat(base));
      const expected = Object.entries(roles).find(([, size]) => size > effective)!;
      assert.equal(toolHeaderFontSize(base, minimum), `var(--text-${expected[0]})`);
      assert.ok(expected[1] > effective);
    }
  });
}

test("default floor12 keeps S/M modest13, L14, XL16; floor16 steps up to18 rather than clamping equal", () => {
  assert.deepEqual(["11px", "12px", "13.5px", "15px"].map(size => toolHeaderFontSize(size, 12)), [
    "var(--text-label)", "var(--text-label)", "var(--text-body)", "var(--text-reading)",
  ]);
  for (const base of ["11px", "12px", "13.5px", "15px"]) assert.equal(toolHeaderFontSize(base, 16), "var(--text-title)");
});

test("header steps reuse browser-scaled roles; neither user floor nor small body defaults change", () => {
  const css = readFileSync(new URL("../typography.css", import.meta.url), "utf8");
  for (const [role, base] of Object.entries(roles)) {
    assert.match(css, new RegExp(`--text-${role}: max\\(var\\(--minimum-text-size, 12px\\), ${base}px, ${base / 16}rem\\)`));
  }
  assert.match(css, /--text-caption: max\(var\(--minimum-text-size, 12px\), 11px, 0\.6875rem\)/);
  assert.match(css, /@utility text-tool-header\s*\{\s*font-size: var\(--tool-header-fs, var\(--text-title\)\)/);
});

{
  for (const density of ["minimal", "preview", "expanded"] as const) {
    test(`${density} primary title uses the shared header role without changing response`, () => {
      // The native Bash tool: an MCP name's namespace leaves the header when a detail exists (TASK-3605).
      const bash = { ...call("Bash", "EXACT_RESPONSE", { description: "Primary summary", command: "printf fixture" }), name: "Bash" };
      const html = markup(<ClaudeToolCallCard call={bash} defaultExpanded={false} groupViewLevel={density} />);
      assert.match(html, /--tool-header-fs:var\(--text-label\)/);
      assert.match(html, /text-tool-header font-semibold/);
      assert.match(html, /text-tool-header italic/);
      assert.match(html, /text-caption tabular-nums/);
      assert.match(html, /@container\/tool-card/);
      // The chip's cap gives up its own 0.25rem margin, so chip plus gap stay within 45%.
      assert.match(html, /mr-1 [^"]*max-w-\[calc\(45%-0\.25rem\)\] shrink-0/);
      assert.match(html, /class="truncate" title="(?:mcp__bawthub__)?Bash"/);
      assert.match(html, /hidden @\[32rem\]\/tool-card:contents/);
      if (density !== "minimal") assert.match(html, /EXACT_RESPONSE/);
      else assert.doesNotMatch(html, /tool-card-body/);
    });
  }
}
