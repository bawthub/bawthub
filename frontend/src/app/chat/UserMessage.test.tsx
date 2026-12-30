import React from "react";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BOTS_QUERY_KEY, type BotRecord } from "@/lib/useBots";
import { derivePalette } from "./botColors";
import { normalizeMessageAuthor, type MessageAuthor } from "./messageAuthor";
import type { Message } from "./useChatStore";
import { UserMessage } from "./UserMessage";
import { useQueuedFolds } from "./turns/queuedRuns";

// TASK-1647/1699: a message shows the ops-approver mark once, on the avatar. A
// bot can author a user-side bubble (an inter-bot message); its big avatar
// carries the seal only (no ring), aligned like any other bot. A person never
// gets a mark.

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
after(() => queryClient.clear());
queryClient.setQueryData<BotRecord[]>(BOTS_QUERY_KEY, [
  { slug: "bot_a", name: "Bot A", avatar: "🤖", color: "sky", tags: ["approve_ops"] } as unknown as BotRecord,
]);

const message = { id: "m1", role: "user", content: "hello", timestamp: Date.now(), animate: false } as unknown as Message;

const render = (author: MessageAuthor, value: Message = message) => renderToStaticMarkup(
  <QueryClientProvider client={queryClient}>
    <UserMessage
      message={value}
      author={author}
      palette={derivePalette("#38bdf8")}
      isSelf={false}
      isOutgoing={false}
      streamState={{ isStreaming: false, startedAt: null }}
    />
  </QueryClientProvider>,
);

test("a bubble authored by an ops-approver bot carries one mark in each layout, never by the name", () => {
  const html = render({
    entityType: "bot", entityId: "bot_a", status: "canonical", displayName: "Bot A",
    color: "sky", avatar: "🤖", avatarRender: null, presentationResolved: true,
  });
  assert.doesNotMatch(html.slice(html.indexOf("Bot A")), /grant-gold/);
  // The column (wide chat or phone) and the avatar by the name (narrow) never show together.
  const columnAt = html.indexOf('class="mt-4 hidden shrink-0 own-column:block"');
  const compactAt = html.indexOf('class="shrink-0 own-column:hidden"');
  assert.ok(columnAt > 0 && compactAt > columnAt);
  const column = html.slice(columnAt, compactAt);
  const compact = html.slice(compactAt, html.indexOf("Bot A"));
  assert.equal(column.match(/grant-gold-seal/g)?.length, 1);
  assert.doesNotMatch(column, /grant-gold-ring/);
  assert.equal(compact.match(/grant-gold-seal/g)?.length, 1);
  // The offset lives on the wrapper, never inside the mark's box.
  assert.doesNotMatch(column.slice(column.indexOf(">")), /\bmt-4\b/);
});

test("a system-authored user-role row renders with system provenance, not an unknown or bot badge", () => {
  const html = render(normalizeMessageAuthor({
    entity_type: "system", entity_id: "approval-continuation:mcp",
    status: "canonical", display_name: "System continuation", color: "slate",
  }));
  assert.match(html, /System continuation/);
  assert.match(html, /hello/);
  assert.match(html, /lucide-cog/);
  assert.doesNotMatch(html, /Unknown participant|grant-gold|>unknown<\/span>/);
});

test("a resumption receipt no longer draws an inline marker; the session divider owns boundaries (TASK-2749)", () => {
  const author = normalizeMessageAuthor({ entity_type: "user", entity_id: "fixture", display_name: "Person", status: "canonical" });
  const accepted = { ...message, sessionResumption: {
    turnId: "t", sessionId: "a", previousSessionId: "b", acceptedAt: 1793550000,
    sessionStartedAt: 1793000000, title: "Earlier investigation",
  } };
  const html = render(author, accepted);
  assert.doesNotMatch(html, /data-session-resumption=|Resumed earlier session/);
  assert.match(html, /hello/);
});

test("a person's bubble carries no grant mark", () => {
  const html = render({
    entityType: "user", entityId: "bot_a", status: "canonical", displayName: "Someone",
    color: null, avatar: null, avatarRender: null, presentationResolved: true,
  } as unknown as MessageAuthor);
  assert.doesNotMatch(html, /grant-gold/);
});

test("an opened system notice shows its original text, with no Markdown, emoji or clean-up (TASK-4733)", () => {
  const system = { entity_type: "system", entity_id: "system", display_name: "System", status: "canonical" };
  const content = '[Finished work: give them the **whole** answer :) <invoke name="x">]\n{"answer": "# Done\\n- `one` :thumbsup:", "done_by": "bot_a", "title": "Import"}';
  const notice = { ...message, id: "raw-notice", content, author: normalizeMessageAuthor(system) } as Message;
  const folded = render(normalizeMessageAuthor(system), notice);
  assert.match(folded, /Bot A finished: Import/);
  assert.doesNotMatch(folded, /whole/);
  // Static markup reads the store's first state, so open it there.
  const initial = useQueuedFolds.getInitialState();
  const { open } = initial;
  initial.open = { "raw-notice": true };
  try {
    const html = render(normalizeMessageAuthor(system), notice);
    assert.ok(html.includes(renderToStaticMarkup(<>{content}</>)));
    assert.doesNotMatch(html, /<strong|<code|<h1|chat-markdown/);
    assert.match(html, /whitespace-pre-wrap/);
  } finally {
    initial.open = open;
  }
});
