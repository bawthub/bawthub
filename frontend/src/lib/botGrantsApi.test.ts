// TASK-1609: the grant list the SPA trusts is exactly the route's shape.
import assert from "node:assert/strict";
import test from "node:test";

import { QueryClient, QueryObserver } from "@tanstack/react-query";

import { BOT_TAGS_QUERY_KEY } from "@/app/tools/useBotTagCatalog";
import { assignableBots } from "@/app/tools/botTagAssignment";
import type { BotTagUse } from "@/app/tools/api-types";
import type { BotRecord } from "./useBots";
import { findGrant, invalidateAfterGrantWrite, parseBotGrantList } from "./botGrantsApi";

const grant = { tag: "approve_ops", bot: "gavel", grantedBy: "bot:snark", grantedAt: "2026-10-28T00:00:00Z" };

test("parses a grant list and finds a held grant", () => {
  const list = parseBotGrantList({ grants: [grant], supported: true, canManage: false });
  assert.deepEqual(list, { grants: [grant], supported: true, canManage: false });
  assert.deepEqual(findGrant(list, "approve_ops", "gavel"), grant);
  assert.equal(findGrant(list, "approve_ops", "snark"), null);
  assert.equal(findGrant(undefined, "approve_ops", "gavel"), null);
});

test("accepts a grant with no recorded granter or time", () => {
  const list = parseBotGrantList({ grants: [{ ...grant, grantedBy: null, grantedAt: null }], supported: true, canManage: true });
  assert.equal(list.grants[0].grantedBy, null);
});

test("refuses anything else", () => {
  for (const body of [
    null,
    "nope",
    { grants: [], supported: true },
    { grants: {}, supported: true, canManage: true },
    { grants: [{ ...grant, bot: 7 }], supported: true, canManage: true },
    { grants: [{ ...grant, grantedAt: 5 }], supported: true, canManage: true },
    { grants: [], supported: "yes", canManage: true },
  ]) {
    assert.throws(() => parseBotGrantList(body), /Invalid grants response/);
  }
});

// Loopy r1 B1: Bot Tags reads holders, the count and the "Grant to a bot"
// candidates from the tag catalog's used_by, a separate query. A grant write
// must refresh it, or the page keeps the old holder after a grant or revoke.
test("a grant or revoke refreshes the Bot Tags holders, count and candidates", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let serverUses: BotTagUse[] = [];
  const observer = new QueryObserver(client, {
    queryKey: BOT_TAGS_QUERY_KEY,
    queryFn: async () => [{ slug: "approve_ops", used_by: serverUses }],
    staleTime: 30_000,
  });
  const unsubscribe = observer.subscribe(() => {});
  const bots = [{ slug: "gavel" }, { slug: "snark" }] as BotRecord[];
  const uses = () => (client.getQueryData(BOT_TAGS_QUERY_KEY) as { used_by: BotTagUse[] }[] | undefined)?.[0]?.used_by ?? [];
  try {
    await observer.refetch();
    assert.equal(uses().length, 0);

    serverUses = [{ bot: "gavel" } as BotTagUse];
    await invalidateAfterGrantWrite(client);
    assert.deepEqual(uses().map((u) => u.bot), ["gavel"]);
    assert.deepEqual(assignableBots(bots, uses()).map((b) => b.slug), ["snark"]);

    serverUses = [];
    await invalidateAfterGrantWrite(client);
    assert.equal(uses().length, 0);
    assert.deepEqual(assignableBots(bots, uses()).map((b) => b.slug), ["gavel", "snark"]);
  } finally {
    unsubscribe();
    client.clear();
  }
});
