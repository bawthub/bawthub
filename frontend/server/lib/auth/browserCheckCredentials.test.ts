import assert from "node:assert/strict";
import test from "node:test";
import { memoryAdapter } from "better-auth/adapters/memory";
import { withBrowserCheckCredentialRefusal } from "./browserCheckCredentials";

const USERS = [{ id: "u-bc", entityId: "browser-check" }, { id: "u-owner", entityId: "owner-1" }];

function fixture() {
  const base = memoryAdapter({})({});
  const writes: string[] = [];
  const record = async <T>(args: { model: string }) => { writes.push(args.model); return {} as T; };
  const tx = { ...base, create: record, update: record, updateMany: async (args: { model: string }) => { writes.push(args.model); return 0; },
    findOne: async <T>(args: { where: { value: unknown }[] }) => (USERS.find((u) => u.id === args.where[0].value) ?? null) as T };
  const adapter = withBrowserCheckCredentialRefusal({ ...tx, transaction: (callback) => callback({ ...tx }) });
  return { adapter, writes };
}

const refused = (error: unknown) => {
  assert.ok(error && typeof error === "object" && "body" in error);
  assert.equal((error as { body: { code: string } }).body.code, "BROWSER_CHECK_SESSION_ONLY");
  return true;
};

test("credential rows for the browser-check account are refused, in and out of transactions", async () => {
  const { adapter, writes } = fixture();
  for (const model of ["passkey", "account", "oauthConsent", "oauthAccessToken", "oauthRefreshToken", "oauthClient"]) {
    await assert.rejects(adapter.create({ model, data: { userId: "u-bc" } }), refused);
    await assert.rejects(adapter.transaction((tx) => tx.create({ model, data: { userId: "u-bc" } })), refused);
  }
  // Moving an existing credential onto the account is refused too.
  const move = { model: "passkey", where: [{ field: "id", value: "p1" }], update: { userId: "u-bc" } };
  await assert.rejects(adapter.update(move), refused);
  await assert.rejects(adapter.updateMany(move), refused);
  assert.deepEqual(writes, []);
});

test("sessions for the account and every write for other users pass through", async () => {
  const { adapter, writes } = fixture();
  await adapter.create({ model: "session", data: { userId: "u-bc" } });
  await adapter.create({ model: "passkey", data: { userId: "u-owner" } });
  await adapter.transaction((tx) => tx.create({ model: "account", data: { userId: "u-owner" } }));
  await adapter.create({ model: "verification", data: { identifier: "x" } });
  await adapter.update({ model: "passkey", where: [{ field: "id", value: "p1" }], update: { counter: 2 } });
  assert.deepEqual(writes, ["session", "passkey", "account", "verification", "passkey"]);
});

test("wrapping preserves adapter identity", () => {
  const base = memoryAdapter({})({});
  assert.equal(withBrowserCheckCredentialRefusal(base), base);
});
