import assert from "node:assert/strict";
import test from "node:test";

import { recipientPaneOpen } from "./recipientPane";

const root = (panes: string[]) => ({
  querySelector: (sel: string) => (panes.some((p) => sel === `[data-chat-pane="${p}"]`) ? ({} as Element) : null),
});

test("the sent notice is suppressed only when the recipient's pane is open", () => {
  (globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s };
  assert.equal(recipientPaneOpen("rook", root(["snark", "rook"])), true);
  assert.equal(recipientPaneOpen("rook", root(["snark"])), false);
  assert.equal(recipientPaneOpen("rook", null), false);
});
