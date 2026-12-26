import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";

/**
 * TASK-3981: the app asks before destructive actions with its own dialog
 * (confirmAction / ConfirmDialog), never the browser's confirm box, which
 * can't name the action and looks foreign on every platform.
 */
const ROOT = join(import.meta.dirname, "..", "..");
const BROWSER_CONFIRM = /(?:\bwindow\.confirm|(?<![\w.$])confirm)\s*\(/;

function* sourceFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* sourceFiles(path);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) yield path;
  }
}

/** A file that defines its own local `confirm` function may call it. */
const definesLocalConfirm = (text: string) =>
  /(?:const|let|function)\s+confirm\b|\[\s*confirm\b|\{\s*[^}]*\bconfirm\b[^}]*\}\s*=/.test(text);

test("no browser confirm() anywhere in the app", () => {
  const offenders: string[] = [];
  for (const file of sourceFiles(ROOT)) {
    const text = readFileSync(file, "utf8");
    const local = definesLocalConfirm(text);
    text.split("\n").forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      if (/window\.confirm\s*\(/.test(line) || (!local && BROWSER_CONFIRM.test(line))) {
        offenders.push(`${relative(ROOT, file)}:${i + 1}`);
      }
    });
  }
  assert.deepEqual(offenders, [], "use confirmAction() from @/lib/ui/confirmAction instead");
});
