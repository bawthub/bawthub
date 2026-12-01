import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { BotTag } from "@/app/tools/api";
import { addableTagOptions, currentTagChips, ungrantedGrantTags } from "./tagChips";

const tag = (slug: string, kind: BotTag["kind"], name = slug): BotTag => ({
  slug, name, description: `${name} description`, kind, capabilities: [], system: kind === "behavior", used_by: [],
});

const CATALOG: BotTag[] = [
  tag("approve_ops", "behavior", "Ops approver"),
  tag("inactive", "behavior", "Inactive"),
  tag("no_global_search", "behavior", "No global search"),
  tag("private", "behavior", "Private"),
  tag("reviewer", "role", "Reviewer"),
  tag("coder", "role", "Coder"),
];

test("TASK-2092: chips list only this bot's tags, grants first, then behaviour, then custom", () => {
  const chips = currentTagChips(["reviewer", "inactive", "approve_ops", "coder"], CATALOG);
  assert.deepEqual(chips.map((c) => [c.slug, c.kind]), [
    ["approve_ops", "grant"],
    ["inactive", "behavior"],
    ["coder", "role"],
    ["reviewer", "role"],
  ]);
});

test("TASK-2092: a private bot shows no_global_search as implied and the picker doesn't offer it", () => {
  const chips = currentTagChips(["private"], CATALOG);
  assert.deepEqual(chips.map((c) => [c.slug, c.kind]), [["private", "behavior"], ["no_global_search", "implied"]]);
  assert.ok(!addableTagOptions(["private"], CATALOG).some((o) => o.slug === "no_global_search"));
  // Stored explicitly, it is a normal removable behaviour chip.
  assert.equal(currentTagChips(["private", "no_global_search"], CATALOG).find((c) => c.slug === "no_global_search")?.kind, "behavior");
});

test("TASK-2092: tags missing from the catalog still show so they can be removed", () => {
  assert.deepEqual(currentTagChips(["ghost"], CATALOG).map((c) => [c.slug, c.kind]), [["ghost", "unknown"]]);
  // Catalog not loaded yet: no false "missing" warning.
  assert.equal(currentTagChips(["ghost"], undefined)[0].kind, "role");
});

test("TASK-2092: the add picker offers unassigned non-grant tags with descriptions; grants are links only", () => {
  const options = addableTagOptions(["coder"], CATALOG);
  assert.deepEqual(options.map((o) => [o.group, o.slug]), [
    ["Behaviour", "private"],
    ["Behaviour", "no_global_search"],
    ["Behaviour", "inactive"],
    ["Custom tags", "reviewer"],
  ]);
  assert.equal(options[3].description, "Reviewer description");
  assert.deepEqual(ungrantedGrantTags(["coder"], CATALOG).map((t) => t.slug), ["approve_ops"]);
  assert.deepEqual(ungrantedGrantTags(["approve_ops"], CATALOG), []);
});

test("TASK-2092: unreadable tags (null) produce no chips and no add options", () => {
  assert.deepEqual(currentTagChips(null, CATALOG), []);
  assert.deepEqual(addableTagOptions(null, CATALOG), []);
});
