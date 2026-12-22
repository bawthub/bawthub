import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { Window } from "happy-dom";
import { MiddleEllipsis } from "../_components/MiddleEllipsis";
import { ToolCardHeaderSummary } from "./ToolCardHeaderInfo";
import { call, staticMarkup } from "./toolResults/testRender";
import { shellCommandText, toolDetail } from "./toolMeta";
import { requestText } from "./toolResults/requestSummary";

const commands = [
  'cd "/srv/dev/.wt-project-agent-TASK-42/frontend" && pnpm test unit-alpha.ts',
  'cd "~/dev/.worktrees/.wt-project-agent-TASK-42/frontend" && pnpm test unit-beta.ts',
  'cd "/srv/source with spaces/project/frontend" && pnpm test unit-gamma.ts',
  `printf '%s\\n' "${"long argument ".repeat(30)}" --distinct-ending`,
  "printf '🧪 café <tag> & \"quoted\"' && echo finished",
  "pwd",
];

for (const command of commands) {
  test(`shell summary preserves both source halves: ${command.slice(-25)}`, () => {
    const args = { command };
    const tool = { ...call("Bash", "output", args), name: "Bash" };
    const window = new Window();
    try {
      const document = window.document;
      document.body.innerHTML = staticMarkup(<ToolCardHeaderSummary call={tool} />);
      const summary = document.querySelector("[data-middle-ellipsis]")!;
      assert.equal(summary.getAttribute("title"), command);
      assert.equal(summary.textContent, command);
      assert.ok(command.startsWith(summary.querySelector("[data-middle-start]")!.textContent!));
      assert.ok(command.endsWith(summary.querySelector("[data-middle-end]")!.textContent!));
      assert.equal(shellCommandText(args), command);
      assert.equal(toolDetail(tool), command);
      assert.deepEqual(JSON.parse(requestText(args)), args);
      assert.deepEqual(tool.arguments, { command });
    } finally { window.happyDOM.abort(); }
  });
}

test("short strings and Unicode never lose characters at the split", () => {
  const window = new Window();
  try {
    for (const text of ["", "x", "ab", "a🧪b", "👩‍💻 path", "<>&\"'"]) {
      window.document.body.innerHTML = staticMarkup(<MiddleEllipsis text={text} />);
      const summary = window.document.querySelector("[data-middle-ellipsis]")!;
      assert.equal(summary.textContent, text);
      assert.equal(summary.getAttribute("title"), text);
      assert.doesNotMatch(summary.innerHTML, /�/);
    }
  } finally { window.happyDOM.abort(); }
});

test("the split never lands on a space, which the browser would not paint", () => {
  const window = new Window();
  try {
    for (const text of ["echo hi", "echo hello", "git  status", "ls -la\nsleep 3"]) {
      window.document.body.innerHTML = staticMarkup(<MiddleEllipsis text={text} />);
      assert.equal(window.document.querySelector("[data-middle-ellipsis]")!.textContent, text);
      assert.doesNotMatch(window.document.querySelector("[data-middle-start]")!.textContent!, /\s$/);
      assert.doesNotMatch(window.document.querySelector("[data-middle-end]")!.textContent!, /^\s/);
    }
  } finally { window.happyDOM.abort(); }
});

test("Codex shell aliases share middle shortening; described commands show the summary then the command", () => {
  const command = commands[1];
  const window = new Window();
  try {
    for (const name of ["shell", "exec_command"]) {
      window.document.body.innerHTML = staticMarkup(<ToolCardHeaderSummary call={{ ...call(name, "ok", { cmd: command }), name }} />);
      assert.equal(window.document.querySelector("[data-middle-ellipsis]")!.textContent, command);
    }
    window.document.body.innerHTML = staticMarkup(<ToolCardHeaderSummary call={{ ...call("Bash", "ok", { command, description: "Run focused checks" }), name: "Bash" }} />);
    // TASK-2840: the description leads; the command fills the rest of the row.
    assert.equal(window.document.querySelector("[data-middle-ellipsis]")!.textContent, command);
    assert.ok(window.document.querySelector("[data-tool-header-summary]")!.textContent!.startsWith("Run focused checks"));
    // TASK-3737: a narrow card has room for one, so only the command hides.
    assert.match(window.document.querySelector("[data-middle-ellipsis]")!.className, /@max-\[32rem\]\/tool-card:hidden/);
    assert.ok(window.document.querySelector("[title]")!.getAttribute("title")!.includes(command));
  } finally { window.happyDOM.abort(); }
});
