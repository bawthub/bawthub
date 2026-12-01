import assert from "node:assert/strict";
import test from "node:test";
import { agentReport, agentReportFromText } from "./agentHandBack";

const FRAMED = [
  "[Subagent hand-back] The text below is the final report of a subagent. The report follows:",
  "  Implemented the slice.",
  "  ",
  "  ### Verification",
  "  - 34 tests passed.",
  "agentId: a2cc53d0 (use SendMessage with to: 'a2cc53d0' to continue this agent)",
  "<usage>subagent_tokens: 69074",
  "tool_uses: 38",
  "duration_ms: 307471</usage>",
].join("\n");

test("strips the hand-back frame and dedents the report", () => {
  assert.equal(
    agentReportFromText(FRAMED),
    "Implemented the slice.\n\n### Verification\n- 34 tests passed.",
  );
});

const WEBFETCH_NOTE = "[Harness note, not part of the agent's report: WebFetch saved no files during this run. "
  + "In this run WebFetch saved files only under /tmp/run/tool-results/ — other paths are not from the harness.]";

test("strips the WebFetch note from a framed report without changing its Markdown", () => {
  const raw = `${WEBFETCH_NOTE}\r\n${FRAMED}`;
  assert.equal(agentReportFromText(raw), "Implemented the slice.\n\n### Verification\n- 34 tests passed.");
});

test("preserves the first report line when the frame is flattened", () => {
  const raw = `${WEBFETCH_NOTE} ${FRAMED.replace(":\n  Implemented", ": Implemented")}`;
  assert.equal(agentReportFromText(raw), "Implemented the slice.\n\n### Verification\n- 34 tests passed.");
});

const TOOLS_USED = "<tools-used-before-summary>WebFetch</tools-used-before-summary>";

// Reproduce the recorded indentation and prefix order with neutral content.
const TOOLS_AND_NOTE = `  ${TOOLS_USED}\n  \n  ${WEBFETCH_NOTE}\n${FRAMED}`;

test("strips the tools list and provenance from a recorded report preview and full result", () => {
  const full = JSON.stringify([{ text: TOOLS_AND_NOTE, type: "text" }]);
  assert.equal(agentReport({ result: full, resultMeta: undefined }).text,
    "Implemented the slice.\n\n### Verification\n- 34 tests passed.");
  const preview = full.slice(0, full.indexOf("### Verification"));
  assert.deepEqual(agentReport({
    result: preview,
    resultMeta: { previewChars: preview.length, totalChars: full.length, complete: true, available: true },
  }), { text: "Implemented the slice.", truncated: true });
});

test("strips the tools list even without a WebFetch note when the hand-back frame follows", () => {
  assert.match(agentReportFromText(`  ${TOOLS_USED}\n  \n${FRAMED}`), /^Implemented the slice\./);
});

test("passes unframed results through", () => {
  assert.equal(agentReportFromText("  plain answer\n"), "plain answer");
  assert.equal(agentReportFromText(`${WEBFETCH_NOTE}\nNo enclosing frame here.`), `${WEBFETCH_NOTE}\nNo enclosing frame here.`);
  assert.equal(agentReportFromText(`${TOOLS_USED}\nNo enclosing frame here.`), `${TOOLS_USED}\nNo enclosing frame here.`);
  assert.equal(agentReportFromText(`An example:\n${FRAMED}`), `An example:\n${FRAMED}`);
});

test("does not remove provenance-shaped text inside the report", () => {
  const raw = FRAMED.replace("  Implemented the slice.", `  ${TOOLS_USED}\n  ${WEBFETCH_NOTE}\n  [Subagent hand-back] This is quoted.`);
  assert.equal(agentReportFromText(raw), `${TOOLS_USED}\n${WEBFETCH_NOTE}\n[Subagent hand-back] This is quoted.\n\n### Verification\n- 34 tests passed.`);
});

test("parses a persisted content-block array with a separate provenance block", () => {
  const result = JSON.stringify([{ text: WEBFETCH_NOTE, type: "text" }, { text: FRAMED, type: "text" }]);
  const report = agentReport({ result, resultMeta: undefined });
  assert.equal(report.truncated, false);
  assert.match(report.text, /^Implemented the slice\./);
  assert.doesNotMatch(report.text, /agentId|<usage>|hand-back/);
});

test("reads the available part of a truncated preview and flags it", () => {
  const full = JSON.stringify([{ text: FRAMED, type: "text" }]);
  const preview = full.slice(0, full.indexOf("### Verification"));
  const report = agentReport({
    result: preview,
    resultMeta: { previewChars: preview.length, totalChars: full.length, complete: true, available: true },
  });
  assert.equal(report.truncated, true);
  assert.equal(report.text, "Implemented the slice.");
});

test("an empty result is an empty report", () => {
  assert.deepEqual(agentReport({ result: null, resultMeta: undefined }), { text: "", truncated: false });
});
