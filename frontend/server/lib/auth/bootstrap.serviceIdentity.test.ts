import assert from "node:assert/strict";
import test from "node:test";
import { freeEntityId } from "./bootstrap";
import { parseUserIds } from "../identity/userDirectory";

test("a service profile reserves its slug without becoming a pickable owner", async () => {
  const payload = { profiles: [{ entity_type: "user", entity_id: "automation", is_service: true }] };
  const people = parseUserIds(payload)!;
  const all = parseUserIds(payload, true)!;
  const directory = {
    has: async (id: string) => people.has(id),
    exists: async (id: string) => all.has(id),
    invalidate() {},
  };
  assert.equal(await directory.has("automation"), false);
  assert.equal(await directory.exists("automation"), true);
  assert.equal(await freeEntityId("Automation", directory), "automation-2");
});
