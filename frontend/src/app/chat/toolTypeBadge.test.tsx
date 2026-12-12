import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { readFileSync } from "node:fs";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { markup, call } from "./toolResults/testRender";
import { TOOL_CARD_GLASS, TOOL_OUTCOME_TONE } from "./outcomeTone";
import { TOOL_HEADER_SPACING, TOOL_ROW_SPACING } from "./toolCardSpacing";

// TASK-1984: Codex natives render through the same card and registry entry.
for (const [kind, names] of [["claude", ["Bash", "Read", "Edit"]], ["codex", ["shell", "image_view", "file_change"]]] as const) {
  for (const density of ["minimal", "preview", "expanded"] as const) {
    for (const name of names) {
      // Expanded Edit mounts the lazy diff viewer, which static markup cannot
      // render; its badge is covered at minimal/preview and in the hue test.
      if (density === "expanded" && name === "Edit") continue;
      test(`${kind} ${density} ${name} badge uses the shared header role without restyling the row`, () => {
        const html = markup(<ClaudeToolCallCard call={{ ...call(name, "RESULT", { file_path: "/fixture.ts", command: "printf fixture" }), name }} defaultExpanded={false} groupViewLevel={density} />);
        if (density === "minimal" && html.includes('data-tool-chip-plain="true"')) {
          // TASK-3062: a minimal card is a plain work-list row: dim tool name, no pill.
          const plain = html.match(/<span data-tool-chip="true" data-tool-chip-plain="true"[^>]*>/)?.[0];
          assert.ok(plain);
          assert.doesNotMatch(plain, /rounded|bg-/);
          assert.ok(html.includes(TOOL_ROW_SPACING));
          assert.match(html, /text-caption tabular-nums/);
          assert.match(html, /--tool-header-fs:var\(--text-label\)/);
          return;
        }
        const badge = html.match(/<span[^>]*class="([^"]*font-semibold[^"]*)"[^>]*>[\s\S]*?<\/span>/)?.[0];
        assert.ok(badge);
        assert.match(badge, /text-tool-header font-semibold/);
        assert.match(badge, /gap-1 rounded-\[6px\] px-2 py-0\.5/);
        // TASK-1979 r5: the chip carries the tool-type hue; the rim carries outcome.
        assert.match(badge, /bg-[a-z]+-500\/10 text-[a-z]+-300/);
        assert.doesNotMatch(badge, /text-white\/90/);
        assert.match(badge, /h-2\.5 w-2\.5/);
        assert.ok(html.includes(TOOL_HEADER_SPACING));
        assert.match(html, /text-caption tabular-nums/);
        assert.match(html, /--tool-header-fs:var\(--text-label\)/);
      });
    }
  }
}

test("chip hue follows tool type: Bash emerald, Read sky, Edit amber (Codex aliases match)", () => {
  for (const [name, hue] of [["Bash", "emerald"], ["Read", "sky"], ["Edit", "amber"], ["shell", "emerald"], ["image_view", "sky"], ["file_change", "amber"]] as const) {
    const html = markup(<ClaudeToolCallCard call={{ ...call(name, "RESULT", { file_path: "/fixture.ts", command: "printf fixture" }), name }} defaultExpanded={false} groupViewLevel="preview" />);
    assert.match(html, new RegExp(`bg-${hue}-500/10 text-${hue}-300`), name);
  }
});

test("chip color follows the saved family variable with the registry default (TASK-1999)", () => {
  for (const [name, family, hex] of [["Bash", "shell", "#6ee7b7"], ["tasks_get", "tasks", "#bef264"]] as const) {
    const html = markup(<ClaudeToolCallCard call={{ ...call(name, "RESULT", { command: "printf fixture" }), name }} defaultExpanded={false} groupViewLevel="preview" />);
    const chip = html.match(/<span data-tool-chip[^>]*>/)?.[0] ?? "";
    assert.ok(chip.includes(`color:var(--tool-chip-${family}, ${hex})`), `${name}: ${chip}`);
  }
  // TASK-3062: the Agent step is a plain row on the work rail, without the chip.
  const agent = markup(<ClaudeToolCallCard call={{ ...call("Agent", "RESULT", { prompt: "p" }), name: "Agent" }} defaultExpanded={false} groupViewLevel="preview" />);
  assert.match(agent, /data-tool-chip-plain="true"/);
  const source = readFileSync(new URL("./ToolCallFullscreenModal.tsx", import.meta.url), "utf8");
  assert.match(source, /toolChipColorStyle\(meta\.family\)/);
});

test("fullscreen badge uses the shared header role and the card's own summary and meta (TASK-2085)", () => {
  const source = readFileSync(new URL("./ToolCallFullscreenModal.tsx", import.meta.url), "utf8");
  assert.match(source, /truncate rounded-\[6px\] px-2\.5 py-1 text-tool-header font-semibold \$\{meta.tintBg\} \$\{meta.tintText\}/);
  assert.match(source, /"--tool-header-fs": bubbleSize\.toolHeaderText/);
  // Same summary + duration/timestamp/size components as the inline header,
  // under the same container so the 32rem tokens-for-duration rule applies.
  assert.match(source, /<ToolCardHeaderSummary call=\{call\} \/>\s*<ToolCardHeaderMeta call=\{call\} \/>/);
  assert.match(source, /@container\/tool-card/);
});

// TASK-2085: opening a card must not drop the header summary.
const headerInfo = (html: string) => {
  const head = html.match(/class="tool-card-head[\s\S]*?(?=<div class="tool-card-body|$)/)?.[0] ?? "";
  const summary = head.match(/<span data-tool-header-summary="1"[\s\S]*?(?=<span class="ml-auto)/)?.[0] ?? "";
  const meta = head.match(/<span class="ml-auto flex shrink-0[^"]*"[^>]*>([\s\S]*?)(?=<button|<svg)/)?.[1] ?? "";
  // TASK-3062: the minimal row hides its dim detail on a narrow row and shows
  // the clock only once opened; compare the content, not those classes.
  const plain = (h: string) => h.replace(/ class="[^"]*"/g, "").replace(/<time[\s\S]*?<\/time>/g, "");
  return { summary: plain(summary), meta: plain(meta), rawSummary: summary };
};
for (const [name, args, result] of [
  ["mcp__bawthub__bots_send_message", { target_bot_id: "caid", message: "hello", task_id: "TASK-1" }, JSON.stringify({ status: "QUEUED", target_bot_id: "caid", task_id: "TASK-1" })],
  ["mcp__bawthub__tasks_get", { task_id: "TASK-7" }, "RESULT"],
  ["Bash", { command: "printf fixture", description: "Print a fixture" }, "fixture"],
  ["Bash", { command: "printf undescribed" }, "fixture"],
] as const) {
  // TASK-2840: a described Bash row shows its description, then its command.
  const describedShell = name === "Bash" && "description" in args;
  test(`${name}${name === "Bash" ? (describedShell ? " (described)" : " (no description)") : ""} header summary and meta are identical in minimal, collapsed and expanded`, () => {
    const c = { ...call(name, result, args), name };
    const states = [
      markup(<ClaudeToolCallCard call={c} defaultExpanded={false} groupViewLevel="minimal" />),
      markup(<ClaudeToolCallCard call={c} defaultExpanded={false} groupViewLevel="preview" />),
      markup(<ClaudeToolCallCard call={c} defaultExpanded groupViewLevel="expanded" />),
    ].map(headerInfo);
    assert.ok(states[0].summary.length > 0, "summary renders");
    assert.ok(states[0].meta.length > 0, "meta band renders");
    if (describedShell) {
      assert.match(states[0].summary, />Print a fixture</);
      assert.match(states[0].summary, /printf fixture/, "the command follows the description");
      assert.ok(states[0].summary.indexOf("Print a fixture") < states[0].summary.indexOf("printf fixture"));
      assert.match(states[0].summary, /title="Print a fixture\n\$ printf fixture"/, "hover names the command");
    } else {
      assert.match(states[0].rawSummary, /text-tool-header text-white\/75/, "one-line detail renders, not only the descriptor");
    }
    if (name === "Bash" && !describedShell) assert.match(states[0].summary, /printf undescribed/, "command is the fallback");
    for (const s of states.slice(1)) {
      assert.equal(s.summary, states[0].summary);
      assert.equal(s.meta, states[0].meta);
    }
  });
}

for (const kind of ["Bash", "tasks_get"] as const) {
  test(`${kind} card is frosted with a shared outcome tone; success stays faint (TASK-1979)`, () => {
    const render = (extra: Record<string, unknown>) => {
      const html = markup(<ClaudeToolCallCard call={{ ...call(kind, "RESULT", { command: "printf fixture" }), ...extra }} defaultExpanded groupViewLevel="expanded" />);
      return html.match(/<div[^>]*class="(tool-card [^"]*)"/)?.[1] ?? "";
    };
    const ok = render({});
    assert.ok(ok.includes(TOOL_CARD_GLASS));
    assert.ok(ok.includes(TOOL_OUTCOME_TONE.done.rim));
    assert.doesNotMatch(ok, /backdrop-blur|rgba\(16,185,129/);
    const failed = render({ error: true });
    assert.ok(failed.includes(TOOL_OUTCOME_TONE.failed.rim) && failed.includes(TOOL_OUTCOME_TONE.failed.glow));
    const running = render({ status: "pending", result: null });
    assert.ok(running.includes(TOOL_OUTCOME_TONE.running.rim) && running.includes(TOOL_OUTCOME_TONE.running.glow));
    assert.ok(render({ status: "interrupted", result: null }).includes(TOOL_OUTCOME_TONE.interrupted.rim));
  });
}
