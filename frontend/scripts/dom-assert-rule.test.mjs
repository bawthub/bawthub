import assert from "node:assert/strict";
import { ESLint, Linter } from "eslint";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { domAssertConfig } from "./dom-assert-rule.mjs";

const frontend = fileURLToPath(new URL("../", import.meta.url));

test("DOM diff guard rejects DOM values and typed collections but permits boolean/scalar assertions", () => {
  const linter = new Linter();
  // The rule-only scan ignores unrelated directives and cannot have its safety rule disabled inline.
  const prefix = `/* eslint-disable @typescript-eslint/no-explicit-any, test-safety/no-dom-assert-diff */
import check from "node:assert/strict";
import { strict as strictCheck } from "node:assert";
import { deepStrictEqual as same } from "node:assert/strict";
const element = document.querySelector("button");
const alias = element;
function mount() { return { controls: () => document.querySelector("button") }; }
const ui = mount();
const previous = ui.controls();
const standIn = { id: "card" } as unknown as HTMLElement;
let fired: HTMLElement[];
fired = [];
const later: HTMLElement[] = [];
const eq = check.equal;
const eqAlias = eq;
const { equal: destructuredEq, ok: aliasedOk } = check;
`;
  const verify = (code) => linter.verify(prefix + code, [domAssertConfig], {
    filename: "src/fixture.test.tsx", allowInlineConfig: false,
  });
  const rejected = verify(`check.equal(alias, null);
strictCheck.strictEqual(document?.querySelector("button"), null);
check.deepEqual([alias], []);
same(screen.getByRole("button"), null);
check.equal(ui.controls(), null);
check.equal(previous, alias);
check.deepEqual(fired, []);
check.deepEqual(later, [standIn]);
check.equal(standIn, null);
check.equal(null, standIn);
eq(document.querySelector("button"), null);
eqAlias(alias, null);
destructuredEq(document.querySelector("button"), null);
`);
  assert.equal(rejected.length, 13, JSON.stringify(rejected.map(({ message }) => message)));
  assert.ok(rejected.every(({ ruleId }) => ruleId === "test-safety/no-dom-assert-diff"));
  assert.deepEqual(verify(`check.ok(alias === null);
strictCheck.equal(element?.textContent, "Send");
check.deepEqual(Array.from(document.querySelectorAll("button"), button => button.textContent), ["Send"]);
same([1, 2], [1, 2]);
check.ok(fired.length === 0);
check.ok(later.length === 1 && later[0] === standIn);
check.equal(fired.length, 0);
eq(element?.textContent, "Send");
eqAlias(1, 1);
destructuredEq(fired.length, 0);
aliasedOk(alias);
const unrelated = { equal() {} }; unrelated.equal(document.querySelector("button"));
const unrelatedEq = unrelated.equal;
const { equal: unrelatedDestructuredEq } = unrelated;
unrelatedEq(alias, null);
unrelatedDestructuredEq(alias, null);
const cycleA = cycleB, cycleB = cycleA;
cycleA(alias, null);
function shadowed(eq) { eq(alias, null); }
`), []);
});

test("a value rebuilt from itself many times is checked in no time (TASK-4918)", () => {
  const writes = Array.from({ length: 40 }, (_, n) => `state = { ...state, n${n}: ${n} };`).join("\n");
  const verify = (last) => new Linter().verify(
    `import assert from "node:assert/strict";\nlet state = {};\n${writes}\n${last}\nassert.deepEqual(state, {});`,
    [domAssertConfig], { filename: "src/fixture.test.tsx" });
  assert.deepEqual(verify(""), []);
  assert.equal(verify("state = { ...state, at: document.body };").length, 1);
});

test("frontend and server tests keep DOM graphs out of Node assertion diffs", async () => {
  // Rule-only config: ignore unrelated inline directives without permitting safety-rule opt-outs.
  // Do not introduce unrelated legacy lint failures or a TS type graph.
  const eslint = new ESLint({
    cwd: frontend, overrideConfigFile: true, overrideConfig: [domAssertConfig], allowInlineConfig: false,
  });
  const results = await eslint.lintFiles(domAssertConfig.files);
  const errors = results.flatMap(({ filePath, messages }) => messages.filter(({ severity }) => severity === 2)
    .map(({ line, column, message }) => `${filePath}:${line}:${column}: ${message}`));
  assert.deepEqual(errors, [], errors.join("\n"));
});
