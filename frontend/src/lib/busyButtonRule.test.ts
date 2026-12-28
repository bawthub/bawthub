/**
 * TASK-4540: a button that starts slow work shows it. This fails when an
 * onClick throws its promise away (`() => void save()`, `async () => …`) and
 * the button has no disabled, loading or aria-busy of its own.
 * Fix: `onClick={(event) => busyClick(event, () => save())}` (lib/pressFeedback.ts), or for the
 * shared Button, return the promise.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const SRC = join(import.meta.dirname, "..");
/** Copy buttons answer with "Copied" within a frame or two, and a repeat is harmless. */
const COPIES = /copy/i;
/** Each answers in another way at once: the menu closes, the row is selected or read, sound starts. */
const ANSWERS_ITSELF = [
  "app/AccountMenu.tsx",
  "app/NotificationCenterControl.tsx",
  "app/chat/AssistantFooter.tsx",
  "app/(app)/(dashboard)/tools/turn-logs/page.tsx",
];

export function silentButtons(source: string, file = "x.tsx"): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && /^(button|Button)$/.test(node.tagName.getText())) {
      const attributes = new Map(node.attributes.properties.filter(ts.isJsxAttribute).map((a) => [a.name.getText(), a]));
      const value = attributes.get("onClick")?.initializer;
      const handler = value && ts.isJsxExpression(value) ? value.expression : undefined;
      const text = handler?.getText() ?? "";
      const silent = handler && ts.isArrowFunction(handler)
        && (/\bvoid [\w(]/.test(text) || (/^async\b/.test(text) && node.tagName.getText() === "button"));
      if (silent && !COPIES.test(text) && !["disabled", "loading", "aria-busy"].some((name) => attributes.has(name))) {
        found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}  ${text.replace(/\s+/g, " ").slice(0, 90)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

test("the rule catches thrown-away work and accepts the fixes", () => {
  assert.equal(silentButtons("<button onClick={() => void save()} />").length, 1);
  assert.equal(silentButtons("<button onClick={async () => { await save(); }} />").length, 1);
  assert.equal(silentButtons("<Button onClick={() => { void save(); }} />").length, 1);
  for (const ok of [
    "<button onClick={(event) => busyClick(event, () => save())} />",
    "<Button onClick={() => save()} />",
    "<button disabled={saving} onClick={() => void save()} />",
    "<button onClick={() => setOpen(true)} />",
    "<button onClick={() => void copy(text)} />",
  ]) assert.deepEqual(silentButtons(ok), [], ok);
});

test("no button starts slow work without showing it", () => {
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx") && !/\.(test|browser|fixture)\.tsx$/.test(file))
    .map((file) => relative(SRC, join(SRC, file)))
    .filter((file) => !ANSWERS_ITSELF.includes(file));
  const found = files.flatMap((file) => silentButtons(readFileSync(join(SRC, file), "utf8"), file));
  assert.deepEqual(found, [], `Buttons with no busy state (see the top of this test):\n${found.join("\n")}`);
});
