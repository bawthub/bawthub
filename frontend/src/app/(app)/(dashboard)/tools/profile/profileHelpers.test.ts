import { strict as assert } from "node:assert";
import { test } from "node:test";
import { groupUserAttributes, profileSubjectKey, runAttributeDelete, shouldHydrateDrafts } from "./profileHelpers";

test("user attributes put shared first and preserve sorted rows and IDs within each owner", () => {
  const rows = ["a", null, "b", "a"].map((owner_bot_id, id) => ({ owner_bot_id, id, key: "theme" }));
  const groups = groupUserAttributes(rows, [
    { slug: "a", name: "Atlas" }, { slug: "b", name: "Birch" }, { slug: "c", name: "Cedar" },
  ]);
  assert.deepEqual(groups.map(({ label, rows }) => [label, rows.map(({ id }) => id)]), [
    ["Shared with every bot", [1]], ["Only Atlas", [0, 3]], ["Only Birch", [2]],
  ]);
});

test("filtered results omit empty sections and never classify an unknown owner as shared", () => {
  assert.deepEqual(groupUserAttributes([], []), []);
  const rows = [{ owner_bot_id: "missing" }];
  assert.deepEqual(groupUserAttributes(rows, []), [{ key: "bot:missing", label: "Only missing", rows }]);
});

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
