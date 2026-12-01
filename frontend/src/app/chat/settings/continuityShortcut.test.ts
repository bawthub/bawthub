import assert from "node:assert/strict";
import { test } from "node:test";
import { toggleHistoryShortcutScope } from "./continuityShortcut";

test("right-click toggles history and clears summaries when switching off", () => {
  assert.equal(toggleHistoryShortcutScope("inline+summaries"), "none");
  assert.equal(toggleHistoryShortcutScope("inline"), "none");
  assert.equal(toggleHistoryShortcutScope("summaries"), "inline+summaries");
  assert.equal(toggleHistoryShortcutScope("none"), "inline");
});
