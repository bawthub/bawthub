import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { fetchModels } from "./useModels";

test("catalog outage throws instead of looking like an empty catalog", async () => {
  await assert.rejects(fetchModels((async () => new Response("down", { status: 502 })) as typeof fetch), /HTTP 502/);
});

test("a failed refetch keeps the previous good catalog", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const good = [{ id: "m1" }];
  await qc.fetchQuery({ queryKey: ["models"], queryFn: () => fetchModels((async () => new Response(JSON.stringify({ data: good }))) as typeof fetch) });
  await qc.fetchQuery({ queryKey: ["models"], staleTime: 0, queryFn: () => fetchModels((async () => new Response("", { status: 503 })) as typeof fetch) }).catch(() => {});
  assert.deepEqual(qc.getQueryData(["models"]), good);
  assert.equal(qc.getQueryState(["models"])?.status, "error");
  qc.clear();
});
