import React from "react";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BOTS_QUERY_KEY, type BotRecord } from "@/lib/useBots";
import { MessageAuthorHeader } from "./MessageAuthorHeader";
import type { MessageAuthor } from "./messageAuthor";
import { NarratorOnlyContext } from "./narrator/narratorLine";
import { SideRowContext } from "./sideChat/sideChatContext";

// TASK-1609: the mobile-only avatar in a message header is hidden from sm up.
// For an approve_ops holder the gold ring wraps that avatar, so the ring and
// its seal must hide with it, or desktop shows a stray seal beside the name.

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
after(() => queryClient.clear());
queryClient.setQueryData<BotRecord[]>(BOTS_QUERY_KEY, [
  { slug: "bot_a", name: "Bot A", avatar: "🤖", color: "sky", tags: ["approve_ops"] } as unknown as BotRecord,
]);

const author: MessageAuthor = {
  entityType: "bot", entityId: "bot_a", status: "canonical", displayName: "Bot A",
  color: "sky", avatar: "🤖", avatarRender: null, presentationResolved: true,
};

const render = () => renderToStaticMarkup(
  <QueryClientProvider client={queryClient}>
    <MessageAuthorHeader author={author} palette={null} showCompactAvatar />
  </QueryClientProvider>,
);

test("an ops approver's compact avatar hides its gold ring with it in a wide chat", () => {
  const html = render();
  assert.match(html, /grant-gold-ring/);
  // The ring is the first child of the hidden element, not outside it.
  assert.match(html, /<span class="shrink-0 wide-chat:hidden">\s*<span class="[^"]*grant-gold-ring/);
  assert.equal(html.match(/grant-gold-ring/g)?.length, 1);
});

// TASK-1647: the grant shows once per header, on the avatar. The ring carries
// the only mark, and nothing gold sits beside the name.
test("an ops approver's header shows exactly one grant mark", () => {
  const html = render();
  assert.equal(html.match(/grant-gold-ring/g)?.length, 1);
  assert.ok((html.match(/grant-gold-seal/g)?.length ?? 0) <= 1);
  const afterAvatar = html.slice(html.indexOf("Bot A"));
  assert.doesNotMatch(afterAvatar, /grant-gold/);
});

// The tab itself carries the state globals.css sizes it by (TASK-3888).
test("only a side chat's header is marked as one", () => {
  const side = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <SideRowContext.Provider value={true}><MessageAuthorHeader author={author} palette={null} /></SideRowContext.Provider>
    </QueryClientProvider>,
  );
  assert.match(side, /^<div data-side-chat=""/);
  assert.match(side, /Side chat/);
  assert.doesNotMatch(render(), /data-side-chat|Side chat/);
});

test("without the mobile avatar the header shows no grant mark at all", () => {
  const html = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <MessageAuthorHeader author={author} palette={null} />
    </QueryClientProvider>,
  );
  assert.doesNotMatch(html, /grant-gold/);
});

test("the caller's words only Narrator heard say so (TASK-4669)", () => {
  const caller: MessageAuthor = { ...author, entityType: "user", entityId: "casey", displayName: "Casey" };
  const tab = (narratorOnly: boolean) => renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <NarratorOnlyContext.Provider value={narratorOnly}>
        <MessageAuthorHeader author={caller} palette={null} showCompactAvatar />
      </NarratorOnlyContext.Provider>
    </QueryClientProvider>,
  );
  assert.match(tab(true), />Casey<.*to OpenAI Narrator only/);
  assert.doesNotMatch(tab(false), /OpenAI Narrator/);
});
