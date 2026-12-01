import { strict as assert } from "node:assert";
import { test } from "node:test";
import { profileSubjectKey, runAttributeDelete, shouldHydrateDrafts } from "./profileHelpers";

test("background refresh of the same subject keeps unsaved draft edits", () => {
  const key = profileSubjectKey("bot", "caid");
  assert.equal(shouldHydrateDrafts(key, key), false);
  assert.equal(shouldHydrateDrafts(null, key), true);
  assert.equal(shouldHydrateDrafts(profileSubjectKey("bot", "al"), key), true);
  assert.equal(shouldHydrateDrafts(key, key, true), true);
});

test("failed attribute delete surfaces an error instead of rejecting", async () => {
  const errors: (string | null)[] = [];
  const ok = await runAttributeDelete(async () => { throw new Error("delete failed"); }, 7, (m) => errors.push(m));
  assert.equal(ok, false);
  assert.deepEqual([...errors], ["delete failed"]); // copy: deepEqual narrows its argument

  const seen: number[] = [];
  const ok2 = await runAttributeDelete(async (id) => { seen.push(id); }, 9, (m) => { errors.push(m); });
  assert.equal(ok2, true);
  assert.deepEqual(seen, [9]);
  assert.equal(errors.at(-1), null);
});
