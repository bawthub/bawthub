import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import { memoryAdapter } from "better-auth/adapters/memory";
import { isPlaceholderVerificationError, withPlaceholderRefusal } from "./placeholderRefusal";

const MESSAGE = 'new row for relation "AuthUser" violates check constraint "AuthUser_placeholder_unverified"';
function violation(code = "P2039", modelName = "AuthUser", cause: unknown = {
  kind: "postgres", code: "23514", originalMessage: MESSAGE,
}) {
  return new Prisma.PrismaClientKnownRequestError("private database detail", {
    code, clientVersion: "7.10.1", meta: { modelName, driverAdapterError: { cause } },
  });
}
const PATCH = { model: "user", where: [{ field: "id", value: "sample" }], update: { emailVerified: true } };
const refused = (error: unknown) => {
  assert.ok(error && typeof error === "object" && "status" in error && "body" in error);
  assert.equal(error.status, "BAD_REQUEST");
  assert.deepEqual(error.body, { code: "PLACEHOLDER_EMAIL_UNVERIFIED", message: "Placeholder email cannot be verified" });
  return true;
};

test("only the observed exact Prisma user CHECK shape is classified", () => {
  assert.equal(isPlaceholderVerificationError(violation()), true);
  for (const error of [
    null, new Error(MESSAGE), { code: "P2039", meta: violation().meta },
    violation("P2002"), violation("P2039", "AuthAccount"),
    violation("P2039", "AuthUser", { kind: "postgres", code: "23514", originalMessage: 'new row for relation "AuthUser" violates check constraint "another_check"' }),
    violation("P2039", "AuthUser", { kind: "postgres", code: "23505", originalMessage: MESSAGE }),
    violation("P2039", "AuthUser", { kind: "other", code: "23514", originalMessage: MESSAGE }),
    violation("P2039", "AuthUser", { kind: "postgres", code: "23514", message: MESSAGE }),
    violation("P2039", "AuthUser", { kind: "postgres", code: "23514", originalMessage: `${MESSAGE} extra` }),
    violation("P2039", "AuthUser", null),
  ]) assert.equal(isPlaceholderVerificationError(error), false);
});

test("user create/update/updateMany translate; other models and unrelated errors propagate by identity", async () => {
  const base = memoryAdapter({})({});
  let error: unknown = violation();
  const fail = async () => { throw error; };
  const adapter = withPlaceholderRefusal({ ...base, create: fail, update: fail, updateMany: fail });
  await assert.rejects(adapter.create({ model: "user", data: {} }), refused);
  await assert.rejects(adapter.update(PATCH), refused);
  await assert.rejects(adapter.updateMany(PATCH), refused);
  await assert.rejects(adapter.update({ ...PATCH, model: "account" }), (actual) => actual === error);
  for (const other of [new Error("database unavailable"), violation("P2002"),
    violation("P2039", "AuthUser", { kind: "postgres", code: "23514", originalMessage: "another CHECK" })]) {
    error = other;
    await assert.rejects(adapter.update(PATCH), (actual) => actual === other);
  }
});

test("transaction-local writes have the same refusal; successful values pass through", async () => {
  const base = memoryAdapter({})({});
  const adapter = withPlaceholderRefusal({
    ...base,
    transaction: (callback) => callback({ ...base, update: async () => { throw violation(); } }),
  });
  await assert.rejects(adapter.transaction((tx) => tx.update(PATCH)), refused);
  const success = { id: "sample", emailVerified: true };
  const good = withPlaceholderRefusal({
    ...base, update: async <T>() => success as T,
    transaction: (callback) => callback({ ...base, update: async <T>() => success as T }),
  });
  assert.equal(await good.update(PATCH), success);
  assert.equal(await good.transaction((tx) => tx.update(PATCH)), success);
});

test("wrapping preserves adapter identity and attached metadata", () => {
  const base = memoryAdapter({})({});
  const metadata = new WeakMap([[base, "schema registration"]]);
  const wrapped = withPlaceholderRefusal(base);
  assert.equal(wrapped, base);
  assert.equal(metadata.get(wrapped), "schema registration");
});
