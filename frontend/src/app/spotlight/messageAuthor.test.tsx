import { strict as assert } from "node:assert";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { messageAuthorLabel } from "./messageAuthor";
import { ResultRow } from "./SearchResults";
import type { SearchResult } from "./SearchProvider";
import type { BotRecord } from "@/lib/useBots";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const user = (name: string) => ({ title: name, author: { type: "user", id: "operator" } });

test("a user-authored message in a bot conversation keeps the user as author", () => {
  assert.equal(messageAuthorLabel(user("Operator"), "snark"), "Operator");
});

test("a user whose display name matches the bot is still shown as the author", () => {
  assert.equal(messageAuthorLabel(user("Snark"), "snark"), "Snark");
});

test("another bot's message in this conversation keeps that bot as author", () => {
  assert.equal(messageAuthorLabel({ title: "Byte", author: { type: "bot", id: "byte" } }, "snark"), "Byte");
});

test("only the conversation's own bot identity hides the author line", () => {
  assert.equal(messageAuthorLabel({ title: "Snark", author: { type: "bot", id: "snark" } }, "snark"), null);
});

test("unattributed messages say so instead of borrowing the bot", () => {
  assert.equal(messageAuthorLabel({ title: "Snark" }, "snark"), "Snark");
  assert.equal(messageAuthorLabel({ title: " " }, "snark"), "Unknown");
});

const snark = { slug: "snark", name: "Snark", color: null, avatar: null, avatar_render: null } as unknown as BotRecord;

function row(result: SearchResult): string {
  // BotChip's avatar reads the query cache; a bare client with no fetching.
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false, gcTime: 0 } } });
  try {
    return renderToStaticMarkup(<QueryClientProvider client={client}><ResultRow result={result} rowKey="k" providerId="messages" icon={() => null} query=""
    selected={false} expanded={false} bot={snark} colors={{}} onSelect={() => {}} onToggle={() => {}} /></QueryClientProvider>);
  } finally {
    client.clear();
  }
}

test("rendered row: a user named like the bot is labelled as the author, then the bot chip", () => {
  const html = row({ id: "1", href: "/x", title: "Snark", author: { type: "user", id: "operator" }, badge: "snark" });
  assert.match(html, />Snark<\/span><span[^>]*>in<\/span><span[^>]*>.*Snark<\/span>/);
});

test("rendered row: the conversation bot's own message shows only the chip", () => {
  const html = row({ id: "2", href: "/x", title: "Snark", author: { type: "bot", id: "snark" }, badge: "snark" });
  assert.doesNotMatch(html, />in</);
});
