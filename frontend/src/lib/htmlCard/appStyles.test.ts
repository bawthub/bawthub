import assert from "node:assert/strict";
import test from "node:test";
import { getAppStyles, resetAppStylesCache } from "./appStyles";

test("a failed app-style collection is not cached (TASK-1981)", async () => {
  resetAppStylesCache();
  // Node has no getComputedStyle, so collecting with a body rejects.
  const doc = { styleSheets: [], location: { origin: "https://dev.example" }, body: {}, baseURI: "https://dev.example/" } as unknown as Document;
  const first = getAppStyles(doc);
  await assert.rejects(first);
  const second = getAppStyles(doc);
  assert.notEqual(second, first, "next card retries instead of reusing the rejection");
  await assert.rejects(second);

  const ok = { styleSheets: [], location: { origin: "https://dev.example" }, body: null, baseURI: "https://dev.example/" } as unknown as Document;
  resetAppStylesCache();
  const good = getAppStyles(ok);
  assert.deepEqual(await good, { rules: [], background: "", color: "", fontFamily: "" });
  assert.equal(getAppStyles(ok), good, "a successful collection is reused while sheets are unchanged");
});
