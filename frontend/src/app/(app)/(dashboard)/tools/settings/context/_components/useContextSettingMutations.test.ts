// TASK-2227: a context save refreshes every context view, not just the saving one.

import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { invalidateContextQueries } from "./useContextSettingMutations";

test("invalidates the bot panel, /new preview and global settings queries", async () => {
  const client = new QueryClient();
  const keys = [["bot-context", "a"], ["context-seed-preview", "a"], ["global-context-settings"], ["unrelated"]];
  for (const key of keys) client.setQueryData(key, 1);
  await invalidateContextQueries(client);
  const invalid = keys.filter((key) => client.getQueryState(key)?.isInvalidated).map((key) => key[0]);
  assert.deepEqual(invalid, ["bot-context", "context-seed-preview", "global-context-settings"]);
});

test("a read in flight before the save does not satisfy the post-save refresh", async () => {
  const client = new QueryClient();
  let database = "before";
  let calls = 0;
  const releases: (() => void)[] = [];
  const queryKey = ["bot-context", "a"];
  client.setQueryData(queryKey, "loaded", { updatedAt: 0 }); // panel already loaded; a background refetch is running
  const observer = new QueryObserver(client, {
    queryKey,
    queryFn: () => {
      calls += 1;
      const value = database;
      return new Promise<string>((resolve) => releases.push(() => resolve(value)));
    },
  });
  const unsubscribe = observer.subscribe(() => {});
  assert.equal(calls, 1); // pre-save read is in flight with the old value
  database = "after";
  const refreshed = invalidateContextQueries(client);
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 2); // restarted, not reused
  for (const release of releases) release();
  await refreshed;
  assert.equal(client.getQueryData(queryKey), "after");
  unsubscribe();
  client.clear();
});

test("is a no-op without a query client", async () => {
  await invalidateContextQueries(undefined);
});
