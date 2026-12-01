import test from "node:test";
import assert from "node:assert/strict";
import { fieldDiffs } from "./catalogProposals";

test("a JSON script diff shows only the changed lines", () => {
  const before = { command_script: JSON.stringify({ action: "restart", repo: "old-name", service: "app" }) };
  const after = { command_script: JSON.stringify({ action: "restart", repo: "new-name", service: "app" }) };
  const [diff] = fieldDiffs({ before, after });
  assert.deepEqual(diff.lines, [{ kind: "removed", text: 'repo: "old-name"' }, { kind: "added", text: 'repo: "new-name"' }]);
  assert.match(diff.full.after, /"repo": "new-name"/);
});

test("scalar fields show old and new values", () => {
  assert.deepEqual(fieldDiffs({ before: { enabled: false }, after: { enabled: true } })[0].lines,
    [{ kind: "removed", text: "false" }, { kind: "added", text: "true" }]);
});

test("reordering list entries is shown, never an empty diff", () => {
  const before = { args_defaults_json: JSON.stringify({ steps: ["a", "b", "c"] }) };
  const after = { args_defaults_json: JSON.stringify({ steps: ["b", "a", "c"] }) };
  const [diff] = fieldDiffs({ before, after });
  assert.deepEqual(diff.lines, [
    { kind: "removed", text: 'steps[0]: "a"' }, { kind: "removed", text: 'steps[1]: "b"' },
    { kind: "added", text: 'steps[0]: "b"' }, { kind: "added", text: 'steps[1]: "a"' },
  ]);
});

test("a change pretty-printing hides falls back to the exact values", () => {
  const [diff] = fieldDiffs({ before: { command_script: '{"a":1}' }, after: { command_script: '{"a": 1}' } });
  assert.deepEqual(diff.lines, [{ kind: "removed", text: '{"a":1}' }, { kind: "added", text: '{"a": 1}' }]);
});

test("the same key edited in different steps names a different path", () => {
  const base = { steps: [{ name: "a", timeout: 1 }, { name: "b", timeout: 1 }] };
  const edit = (i: number) => {
    const next = structuredClone(base);
    next.steps[i].timeout = 2;
    return fieldDiffs({ before: { d: JSON.stringify(base) }, after: { d: JSON.stringify(next) } })[0].lines;
  };
  assert.deepEqual(edit(0), [{ kind: "removed", text: "steps[0].timeout: 1" }, { kind: "added", text: "steps[0].timeout: 2" }]);
  assert.deepEqual(edit(1), [{ kind: "removed", text: "steps[1].timeout: 1" }, { kind: "added", text: "steps[1].timeout: 2" }]);
});
