import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { useCatalogProposals } from "./catalogProposals";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  useCatalogProposals.setState({ batches: [], error: null, loaded: false });
});

const batch = (id: string) => ({ batch_id: id, reason: "r", proposed_by: "bot", created_at: null, status: "pending", items: [] });

function respond(status: number, body: unknown) {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}

test("pending catalog batches load into the shared store and count once each", async () => {
  respond(200, { batches: [batch("a"), batch("b"), batch("c")] });
  await useCatalogProposals.getState().load();
  const s = useCatalogProposals.getState();
  assert.equal(s.batches.length, 3);
  assert.equal(s.error, null);
  assert.equal(s.loaded, true);
});

test("a failed refresh reports an error and keeps the batches already known", async () => {
  respond(200, { batches: [batch("a")] });
  await useCatalogProposals.getState().load();
  respond(500, { detail: "boom" });
  await useCatalogProposals.getState().load();
  const s = useCatalogProposals.getState();
  assert.equal(s.batches.length, 1);
  assert.ok(s.error);
});
