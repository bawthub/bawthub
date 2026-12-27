// TASK-4224: an empty bot picker says loading, failed or empty, never a guess.
import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BOTS_QUERY_KEY } from "@/lib/useBots";
import { useBotListMessage } from "./useBotListMessage";

function Message() { return <>{useBotListMessage("No bots available")}</>; }

function shown(client: QueryClient) {
  return renderToStaticMarkup(<QueryClientProvider client={client}><Message /></QueryClientProvider>)
    .replace("&#x27;", "'");
}

test("loading, failed and empty are three different messages", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
  t.after(() => client.clear());
  assert.equal(shown(client), "Loading bots…");
  await client.prefetchQuery({ queryKey: BOTS_QUERY_KEY, queryFn: async () => { throw new Error("down"); } });
  assert.equal(shown(client), "Couldn't load bots.");
  client.setQueryData(BOTS_QUERY_KEY, []);
  assert.equal(shown(client), "No bots available");
});
