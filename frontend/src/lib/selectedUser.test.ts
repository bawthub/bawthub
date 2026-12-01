import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isUserRequiredResponse,
  resolveSessionUser,
  parseStoredSelection,
  parseUserProfiles,
  serializeSelection,
  validateSelection,
} from "./selectedUser";

const PROFILES_PAYLOAD = {
  profiles: [
    { entity_type: "user", entity_id: "default", display_name: null },
    { entity_type: "user", entity_id: "system", display_name: null },
    { entity_type: "user", entity_id: "operator", display_name: "Operator", avatar: "⚓", color: "#012f7b" },
    { entity_type: "user", entity_id: "sam", display_name: "", email: "sam@example.com" },
    { entity_type: "user", entity_id: "sam", display_name: "Duplicate" },
    { entity_type: "bot", entity_id: "byte", display_name: "Byte" },
    { entity_type: "user", entity_id: "bad id", display_name: "Spaces" },
    { entity_type: "user", entity_id: "fixture-address@owner.example.test", display_name: "Email" },
    null,
    "junk",
  ],
};

test("profile list keeps only real, pickable users", () => {
  const users = parseUserProfiles(PROFILES_PAYLOAD);
  assert.deepEqual(users?.map((u) => u.id), ["operator", "sam"]);
  assert.equal(users?.[0].displayName, "Operator");
  assert.equal(users?.[0].avatar, "⚓");
  assert.equal(users?.[1].displayName, "sam", "blank display name falls back to the id");
  assert.equal(parseUserProfiles({}), null);
  assert.equal(parseUserProfiles(null), null);
  assert.deepEqual(parseUserProfiles({ profiles: [] }), []);
});

test("service flag, not identity spelling, controls person selection", () => {
  const users = parseUserProfiles({ profiles: [
    { entity_type: "user", entity_id: "alex", is_service: true },
    { entity_type: "user", entity_id: "dns-watchdog", is_service: false },
    { entity_type: "user", entity_id: "legacy" },
    { entity_type: "user", entity_id: "malformed", is_service: "false" },
  ] })!;
  assert.deepEqual(users.map((user) => user.id), ["dns-watchdog", "legacy"]);
  assert.equal(validateSelection("alex", users), null);
});

test("a stored service identity is discarded rather than adopted", async () => {
  const fetcher = (async (url: string) => Response.json(String(url) === "/api/chat/auth"
    ? { user: null, entity_id: null }
    : { profiles: [
      { entity_type: "user", entity_id: "automation", is_service: true },
      { entity_type: "user", entity_id: "person", is_service: false },
    ] })) as unknown as typeof fetch;
  const outcome = await resolveSessionUser({ kind: "candidate", id: "automation", legacy: false }, fetcher);
  assert.equal(outcome.kind, "pick");
  if (outcome.kind === "pick") {
    assert.equal(outcome.discarded, true);
    assert.deepEqual(outcome.users.map((user) => user.id), ["person"]);
  }
});

test("stored selection: v1 record round-trips", () => {
  assert.deepEqual(parseStoredSelection(serializeSelection("operator")), { kind: "candidate", id: "operator", legacy: false });
});

test("stored selection: nothing stored is 'none'", () => {
  for (const raw of [null, undefined, ""]) assert.deepEqual(parseStoredSelection(raw), { kind: "none" });
});

test("stored selection: bare legacy id is only a migration candidate", () => {
  assert.deepEqual(parseStoredSelection("operator"), { kind: "candidate", id: "operator", legacy: true });
  assert.deepEqual(parseStoredSelection('"operator"'), { kind: "candidate", id: "operator", legacy: true });
});

test("stored selection: garbage is invalid", () => {
  for (const raw of [
    "{not json",
    "fixture-address@owner.example.test",
    "default",
    "has space",
    "-leading",
    "x".repeat(129),
    "[]",
    "42",
    "null",
    "true",
    '{"id":"operator"}',
    '{"v":2,"id":"operator"}',
    '{"v":"1","id":"operator"}',
    '{"v":1,"id":""}',
    '{"v":1,"id":"fixture-address@owner.example.test"}',
    '{"v":1,"id":"operator","admin":true}',
    '{"v":1,"id":["operator"]}',
  ]) {
    assert.deepEqual(parseStoredSelection(raw), { kind: "invalid" }, raw);
  }
});

test("validation: only a live user passes", () => {
  const users = parseUserProfiles(PROFILES_PAYLOAD) ?? [];
  assert.equal(validateSelection("operator", users)?.id, "operator");
  assert.equal(validateSelection("deleted-user", users), null, "deleted / unknown user");
  assert.equal(validateSelection("default", users), null, "placeholder profile");
  assert.equal(validateSelection("system", users), null, "background-job owner");
  assert.equal(validateSelection("byte", users), null, "a bot is not a user");
  assert.equal(validateSelection("", users), null);
  assert.equal(validateSelection(null, users), null);
  assert.equal(validateSelection("operator", []), null, "empty directory validates nothing");
});

test("only the guard's 401 counts as user-required", () => {
  const res = (status: number, header?: string) => ({
    status,
    headers: new Headers(header ? { "X-BawtHub-User-Required": header } : {}),
  });
  assert.equal(isUserRequiredResponse(res(401, "1")), true);
  assert.equal(isUserRequiredResponse(res(401)), false, "other 401s (SSO) are not ours");
  assert.equal(isUserRequiredResponse(res(403, "1")), false);
  assert.equal(isUserRequiredResponse(res(200, "1")), false);
});

test("a trusted identity no profile matches resolves as unresolved, never as a picker (TASK-1564)", async () => {
  const calls: string[] = [];
  const fetcher = (async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ user: null, entity_id: null, identity_unresolved: true }), { status: 200 });
  }) as unknown as typeof fetch;
  assert.deepEqual(await resolveSessionUser({ kind: "none" }, fetcher), { kind: "unresolved" });
  assert.deepEqual(calls, ["/api/chat/auth"], "no user list is fetched for a picker the server would refuse");
});
