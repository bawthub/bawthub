import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./ComposerNewChatButton.tsx", import.meta.url), "utf8");

test("attachment portal carries its own native selection protection", () => {
  // AnchoredPopover portals to document.body; trigger styles cannot protect it.
  const popup = source.slice(source.indexOf("<AnchoredPopover"));
  assert.match(popup, /className="[^"]*select-none[^"]*\[-webkit-touch-callout:none\]/);
  const item = popup.slice(popup.indexOf("<button"));
  assert.match(item, /className="[^"]*select-none/);
  assert.match(item, /onContextMenu=\{\(event\) => event\.preventDefault\(\)\}/);
});

test("plus trigger protects WebKit selection without changing file-picker activation", () => {
  assert.match(source, /WebkitTouchCallout: "none", WebkitUserSelect: "none"/);
  assert.match(source, /onClick=\{\(\) => \{ setAttachOpen\(false\); onAttachImages\(\); \}\}/);
});
