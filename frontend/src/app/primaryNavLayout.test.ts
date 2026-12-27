import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8");

test("every page sized from the menus also counts the folded ops strip, which has height only while it shows (TASK-3752)", () => {
  assert.match(css, /html \{\s*--ops-row-size: 36px;\s*--ops-row-height: 0px;\s*--ops-strip-offset: var\(--ops-row-height\);\s*--ops-chat-top-room: var\(--ops-row-size\);/);
  assert.match(css, /html\[data-ops-row-shown\] \{\s*--ops-row-height: var\(--ops-row-size\);/);
  assert.match(css, /html\[data-ops-row-off\],\s*html\[data-desktop-avatar\] \{\s*--ops-row-height: 0px;\s*--ops-chat-top-room: 0px;/);
  // Chat's room is constant: the strip lies over the transcript without moving it.
  const messages = readFileSync(new URL("./chat/MessageList.tsx", import.meta.url), "utf8");
  assert.match(messages, /paddingTop: 'calc\([^']* \+ var\(--ops-chat-top-room, 0px\) \+ /);
  assert.doesNotMatch(messages, /--ops-row-height|--ops-strip-offset/);
  for (const path of [
    "../routes.tsx", "./(app)/(dashboard)/repos/pageScroll.ts",
    "./(app)/(dashboard)/repos/scope/ScopedChangesPage.tsx", "./(app)/(dashboard)/tasks/board/page.tsx",
    "./(app)/(dashboard)/tasks/page.tsx", "./(app)/(dashboard)/tools/turn-logs/page.tsx", "./(app)/(dashboard)/tools/chat/page.tsx",
  ]) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    // Every line that subtracts or adds the menu bar's height counts the strip too, with its restart and freeze rows.
    for (const line of source.split("\n").filter((l) => /calc\(.*--app-nav-height/.test(l))) {
      assert.match(line, /--ops-strip-offset/, `${path}: ${line.trim()}`);
    }
  }
});
