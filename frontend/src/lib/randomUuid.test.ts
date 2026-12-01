// TASK-1287: randomUuid() must work outside secure contexts. Browsers only
// expose crypto.randomUUID on HTTPS/localhost; self-hosted tenants serve plain
// HTTP on the LAN, where the home page crashed on first render.
//
// Run with: `node --import tsx --test src/lib/randomUuid.test.ts`
import assert from "node:assert/strict";
import test from "node:test";

import { randomUuid } from "./randomUuid";

const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function withCrypto<T>(value: unknown, run: () => T): T {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value, configurable: true, writable: true });
  try {
    return run();
  } finally {
    if (original) Object.defineProperty(globalThis, "crypto", original);
  }
}

test("uses the native crypto.randomUUID when the context provides it", () => {
  const native = "11111111-2222-4333-8444-555555555555";
  const id = withCrypto(
    { randomUUID: () => native, getRandomValues: () => assert.fail("must not fall back") },
    randomUuid,
  );
  assert.equal(id, native);
});

test("falls back to getRandomValues when randomUUID is missing (plain HTTP)", () => {
  const real = globalThis.crypto;
  let calls = 0;
  const insecure = {
    getRandomValues: (array: Uint8Array<ArrayBuffer>) => {
      calls += 1;
      return real.getRandomValues(array);
    },
  };
  const ids = withCrypto(insecure, () => Array.from({ length: 200 }, randomUuid));
  assert.equal(calls, 200);
  for (const id of ids) assert.match(id, V4);
  assert.equal(new Set(ids).size, ids.length);
});

test("fallback sets the RFC 4122 version and variant bits from random bytes", () => {
  const id = withCrypto(
    {
      getRandomValues: <A extends ArrayBufferView | null>(array: A) => {
        (array as unknown as Uint8Array).fill(0xff);
        return array;
      },
    },
    randomUuid,
  );
  assert.equal(id, "ffffffff-ffff-4fff-bfff-ffffffffffff");
});
