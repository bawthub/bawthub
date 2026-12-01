import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { parseInactiveUsageProviders, writeInactiveUsageProvider } from "./useInactiveUsageProviders";

test("inactive provider IDs are read from a global setting, not per-limit active flags", () => {
  assert.deepEqual(parseInactiveUsageProviders(["kimi_coding", 12, null, "claude"]), ["kimi_coding", "claude"]);
  assert.deepEqual(parseInactiveUsageProviders(undefined), []);
  assert.deepEqual(parseInactiveUsageProviders("kimi_coding"), []);
});

test("hiding a provider before settings load keeps the other hidden providers", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const saved: string[][] = [];
  await writeInactiveUsageProvider(qc, "claude", true, {
    load: async () => ({ inactive_usage_providers: ["kimi_coding"] }),
    save: async (next) => { saved.push(next); },
  });
  assert.deepEqual(saved, [["kimi_coding", "claude"]]);
});

test("a failed settings load refuses the write instead of replacing the list", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const saved: string[][] = [];
  await assert.rejects(writeInactiveUsageProvider(qc, "claude", true, {
    load: async () => { throw new Error("502"); },
    save: async (next) => { saved.push(next); },
  }));
  assert.deepEqual(saved, []);
});
