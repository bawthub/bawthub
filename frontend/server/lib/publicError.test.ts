import assert from "node:assert/strict";
import { test } from "node:test";
import { Prisma } from "@prisma/client";
import { namesDatabase, publicErrorText } from "./publicError";

const LEAK = "Can't reach database server at `db.internal:5432` as user tenant_user (192.0.2.7)";

function quietly<T>(run: () => T): { value: T; logged: unknown[][] } {
  const logged: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  try { return { value: run(), logged }; } finally { console.error = original; }
}

test("Prisma initialization error text is withheld and logged", () => {
  const error = new Prisma.PrismaClientInitializationError(LEAK, "7.8.0");
  const { value, logged } = quietly(() => publicErrorText(error, "uploads", "Unknown error"));

  assert.equal(value, "Internal error (PrismaClientInitializationError); see the server log");
  assert.ok(!value.includes("db.internal") && !value.includes("tenant_user"));
  assert.equal(logged.length, 1);
  assert.equal(logged[0][1], error);
});

test("Prisma request error is recognised", () => {
  const error = new Prisma.PrismaClientKnownRequestError(LEAK, { code: "P1001", clientVersion: "7.8.0" });
  assert.ok(namesDatabase(error));
});

test("a domain error wrapping a driver error through cause is withheld", () => {
  const driver = Object.assign(new Error(LEAK), { name: "DriverAdapterError" });
  const wrapped = new Error(`initiative write failed: ${driver.message}`, { cause: driver });
  const { value } = quietly(() => publicErrorText(wrapped, "task-initiative", "x"));
  assert.equal(value, "Internal error (Error); see the server log");
});

test("domain errors keep their caller-facing message", () => {
  const { value, logged } = quietly(() => publicErrorText(new Error("Dependency TASK-9 not found"), "deps", "Invalid dependency"));
  assert.equal(value, "Dependency TASK-9 not found");
  assert.equal(logged.length, 0);
  assert.equal(publicErrorText("odd", "deps", "Invalid dependency"), "Invalid dependency");
});
