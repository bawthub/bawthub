import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { EditBody } from "./toolBodies/NativeToolBodies";
import { ToolRequest, ToolResponse } from "./toolResults/ToolRequestResponse";
import { RawToggle, ToolResultFrame } from "./toolResults/ToolResultParts";
import { markup, call } from "./toolResults/testRender";
import { TOOL_BODY_PADDING, TOOL_DISCLOSURE_TARGET, TOOL_HEADER_SPACING, TOOL_ROW_SPACING } from "./toolCardSpacing";
import { GroupedToolCards } from "./GroupedToolCards";
import AgentActivityRow from "./AgentActivityRow";
import ActiveToolPreview from "./ActiveToolPreview";

const fixture = call("fixture", "EXACTRESPONSE", { file_path: "/fixture.ts", payload: { text: "LAZYREQUEST" } });

// TASK-2043: one compact spacing at every width; only touch floors vary.
const NO_BREAKPOINT_SPACING = /(?:max-sm|sm):(?:p[xy]?|gap(?:-[xy])?|space-y)-/;

test("compact whitespace applies at all widths without shrinking type; only touch floors vary", () => {
  assert.equal(TOOL_DISCLOSURE_TARGET, "min-h-6 max-sm:min-h-8 sm:[@media(pointer:coarse)]:min-h-8");
  // TASK-2062: even inset on all four sides.
  assert.match(TOOL_HEADER_SPACING, /gap-1 p-1$/);
  assert.equal(TOOL_BODY_PADDING, "p-1");
  assert.doesNotMatch(TOOL_HEADER_SPACING, NO_BREAKPOINT_SPACING);
  // The full-width header remains the toggle; not text metrics or density/content policy.
  assert.doesNotMatch(TOOL_HEADER_SPACING, /text-|leading-|scale-/);
});

test("compact gaps within and between native groups and in legacy activity at all widths", () => {
  const calls = [fixture, { ...fixture, key: "second" }, { ...fixture, key: "third", name: "Read" }];
  const html = markup(<GroupedToolCards items={calls} getName={item => item.name} getKey={item => item.key}
    renderCard={item => <span>{item.key}</span>} />);
  assert.equal(html.match(/\bgap-x-2\.5 gap-y-2(?=[\s"])/g)?.length, 3);
  assert.match(html, /grid items-start gap-x-2\.5 gap-y-2 \[&(?:amp;)?&gt;\.tool-card\]:min-w-0/);
  assert.doesNotMatch(html, NO_BREAKPOINT_SPACING);
  const legacy = markup(<AgentActivityRow messageId="spacing-fixture" calls={calls} pending={false} defaultCollapsed={false} />);
  assert.match(legacy, /class="space-y-2"/);
});

test("active preview owns its compact padding at all widths", () => {
  const html = markup(<ActiveToolPreview call={{ ...fixture, name: "Bash", status: "pending", result: null,
    arguments: { command: "printf 'fixture'" } }} expanded />);
  assert.match(html, /px-1 py-0\.5"/);
  assert.doesNotMatch(html, NO_BREAKPOINT_SPACING);
  // TASK-2094: a running shell card is just its command block.
  assert.doesNotMatch(html, /No response yet|data-tool-request="1"|>Raw</);
});

// TASK-1984: one card for every tool; Codex bare MCP names get the same layout.
for (const [name, toolName] of [["unknown", "fixture"], ["codex mcp", "tasks_fixture"]] as const) {
  for (const density of ["minimal", "preview", "expanded"] as const) {
    test(`${name} ${density}: compact header/body preserves density and supplied response`, () => {
      const html = markup(<ClaudeToolCallCard call={{ ...fixture, name: toolName }} defaultExpanded={false} groupViewLevel={density} />);
      // TASK-3062: a header-only (minimal) card is a plain work-list row.
      assert.ok(html.includes(density === "minimal" ? TOOL_ROW_SPACING : TOOL_HEADER_SPACING));
      if (density === "minimal") {
        assert.doesNotMatch(html, /data-tool-request|data-tool-response|tool-card-body/);
      } else {
        assert.ok(html.includes(TOOL_BODY_PADDING));
        assert.match(html, /EXACTRESPONSE/);
        assert.match(html, /data-tool-response-label="1"/);
        assert.doesNotMatch(html, /data-tool-request-full|LAZYREQUEST/);
        if (density === "preview") assert.match(html, /max-h-\[160px\]/);
      }
    });
  }
}

{
  for (const expanded of [false, true]) {
    test(`${expanded ? "down" : "right"} chevron follows its header, not nested card ancestors`, () => {
      const html = markup(<ClaudeToolCallCard call={fixture} defaultExpanded={expanded} />);
      assert.match(html, /class="(?:tool-card-head )?group\/tool-header flex/);
      assert.equal(html.split("group/tool-header").length - 1, 1);
      assert.match(html, /group-hover\/tool-header:text-white\/90/);
      assert.doesNotMatch(html, /group-hover\/card:text-white\/90/);
      assert.match(html, new RegExp(`lucide-chevron-${expanded ? "down" : "right"}`));
      assert.match(html, new RegExp(`aria-expanded="${expanded}"`));
      // Root hover still owns the existing copy/footer controls.
      assert.match(html, /group\/card/);
      assert.match(html, /role="button" tabindex="0"/);
    });
  }
}

test("Request/Response and Raw tighten spacing without changing typography/content/lazy state", () => {
  const html = markup(<><ToolRequest args={fixture.arguments} /><ToolResponse call={fixture}>EXACTRESPONSE</ToolResponse>
    <RawToggle args={fixture.arguments} result={fixture.result} expanded /></>);
  assert.equal(html.split(TOOL_DISCLOSURE_TARGET).length - 1, 2);
  assert.match(html, /space-y-0\.5/);
  assert.match(html, /text-tool/);
  assert.match(html, /EXACTRESPONSE/);
  assert.match(html, />Raw</);
  assert.doesNotMatch(html, /data-tool-request-full|data-tool-raw="1"|LAZYREQUEST/);
});

test("specialized result frames use reduced inset and section gaps", () => {
  const html = markup(<ToolResultFrame><ToolResponse call={fixture}>EXACTRESPONSE</ToolResponse></ToolResultFrame>);
  assert.match(html, /space-y-0\.5 rounded-md/);
  assert.match(html, /px-1 py-0\.5"/);
  assert.doesNotMatch(html, NO_BREAKPOINT_SPACING);
  assert.match(html, /EXACTRESPONSE/);
});

test("applied Edit is diff-first with only the Raw disclosure; a failed Edit keeps its response first", () => {
  const args = { file_path: "/fixture.ts", old_string: "old", new_string: "new" };
  const html = markup(<EditBody call={{ ...fixture, name: "Edit", arguments: args }} />);
  // TASK-2051: just the diff; the card header names the file, the exact response lives in Raw.
  assert.equal(html.split(TOOL_DISCLOSURE_TARGET).length - 1, 1);
  assert.match(html, /data-tool-edit-applied="1"/);
  assert.doesNotMatch(html, /data-tool-requested-change|data-tool-response/);
  assert.match(html, /space-y-0\.5/);

  const failed = markup(<EditBody call={{ ...fixture, name: "Edit", arguments: args, error: true }} />);
  assert.equal(failed.split(TOOL_DISCLOSURE_TARGET).length - 1, 3);
  assert.ok(failed.indexOf("EXACTRESPONSE") < failed.indexOf("data-tool-requested-change"));
});
