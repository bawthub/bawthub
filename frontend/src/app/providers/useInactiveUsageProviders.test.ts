import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { toolsApi } from "@/app/tools/api";
import { parseInactiveUsageProviders, writeInactiveUsageProvider } from "./useInactiveUsageProviders";

test("inactive provider IDs are read from a global setting, not per-limit active flags", () => {
  assert.deepEqual(parseInactiveUsageProviders(["kimi_coding", 12, null, "claude"]), ["kimi_coding", "claude"]);
  assert.deepEqual(parseInactiveUsageProviders(undefined), []);
  assert.deepEqual(parseInactiveUsageProviders("kimi_coding"), []);
});

type Rows = { settings: Array<{ key: string; value: unknown }> };

function server(t: TestContext, load: () => Promise<Rows>) {
  const saved: unknown[] = [];
  t.mock.method(toolsApi, "getRuntimeSettings", load);
  t.mock.method(toolsApi, "setRuntimeSetting", async (_scope: string, _key: string, next: unknown) => { saved.push(next); });
  return saved;
}

test("hiding a provider keeps the ones hidden since this window last loaded the list", async (t) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["runtime-settings", "global"], { settings: [] });
  const saved = server(t, async () => ({ settings: [{ key: "inactive_usage_providers", value: ["kimi_coding"] }] }));
  await writeInactiveUsageProvider(qc, "claude", true);
  assert.deepEqual(saved, [["kimi_coding", "claude"]]);
  assert.deepEqual(qc.getQueryData<Rows>(["runtime-settings", "global"])?.settings, [
    { key: "inactive_usage_providers", value: ["kimi_coding", "claude"] },
  ]);
});

test("a failed settings load refuses the write instead of replacing the list", async (t) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const saved = server(t, async () => { throw new Error("502"); });
  await assert.rejects(writeInactiveUsageProvider(qc, "claude", true));
  assert.deepEqual(saved, []);
});
