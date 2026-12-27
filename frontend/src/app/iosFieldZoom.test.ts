import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// TASK-4312: the 16px rule lost to a field's own `!text-caption`, so iOS zoomed
// the Memory page on a tap. Among important rules the earlier layer wins, so it
// holds only as !important in the base layer, ahead of the utilities.
test("no field can go under the 16px that keeps iOS from zooming the page", () => {
  const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8");
  assert.match(css, /@layer base \{\s*@supports \(-webkit-touch-callout: none\) \{\s*@media \(pointer: coarse\) \{\s*input[^{]*textarea,\s*select \{\s*font-size: 16px !important;/);
});
