// TASK-1467: the server refuses to start on a stale generated Prisma client.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Prisma } from "@prisma/client";
import { assertPrismaClientCurrent, PrismaClientDrift, schemaShape, shapeDrift, clientShape } from "./prismaClientDrift";

const SCHEMA = `
generator client {
  provider = "prisma-client-js"
}

// A comment { with braces }
model AuthUser {
  id    String @id
  /// doc comment
  email String @unique
  // old String
  passkeys AuthPasskey[]
  embedding Unsupported("vector(384)")?

  @@index([email])
}

model AuthPasskey {
  id     String   @id
  userId String
  user   AuthUser @relation(fields: [userId], references: [id])
}

enum Role {
  admin
  member
}
`;

const dmmf = (models: Record<string, string[]>) => ({
  datamodel: { models: Object.entries(models).map(([name, fields]) => ({ name, fields: fields.map((f) => ({ name: f })) })) },
});

test("schema parsing keeps models and field names, skips comments, attributes, Unsupported columns and enums", () => {
  assert.deepEqual(
    [...schemaShape(SCHEMA)].map(([m, f]) => [m, [...f]]),
    [["AuthUser", ["id", "email", "passkeys"]], ["AuthPasskey", ["id", "userId", "user"]]],
  );
});

test("a client generated before a model was added is drift (the live authPasskey failure)", () => {
  const drift = shapeDrift(schemaShape(SCHEMA), clientShape(dmmf({ AuthUser: ["id", "email"] })));
  assert.deepEqual(drift, ["AuthUser.passkeys is missing from the client", "model AuthPasskey is missing from the client"]);
});

test("removed models and fields are drift too", () => {
  const drift = shapeDrift(
    schemaShape(SCHEMA),
    clientShape(dmmf({ AuthUser: ["id", "email", "passkeys", "gone"], AuthPasskey: ["id", "userId", "user"], Old: ["id"] })),
  );
  assert.deepEqual(drift, ["AuthUser.gone is in the client but not the schema", "model Old is in the client but not the schema"]);
});

test("assertPrismaClientCurrent throws with the fix, and passes a current client", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "prisma-drift-"));
  const file = path.join(dir, "schema.prisma");
  writeFileSync(file, SCHEMA);
  assert.throws(() => assertPrismaClientCurrent(file, dmmf({ AuthUser: ["id", "email", "passkeys"] })), (err: unknown) =>
    err instanceof PrismaClientDrift && /AuthPasskey is missing/.test(err.message) && /pnpm db:generate/.test(err.message));
  assertPrismaClientCurrent(file, dmmf({ AuthUser: ["id", "email", "passkeys"], AuthPasskey: ["id", "userId", "user"] }));
  assert.throws(() => assertPrismaClientCurrent(path.join(dir, "missing.prisma"), dmmf({})), PrismaClientDrift);
});

test("this repo's generated client matches its schema", () => {
  assertPrismaClientCurrent(path.join(import.meta.dirname, "../../prisma/schema.prisma"), Prisma.dmmf);
});
