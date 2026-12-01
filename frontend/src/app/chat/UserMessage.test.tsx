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

test("a bubble authored by an ops-approver bot carries the seal once, no ring, unshifted avatar", () => {
  const html = render({
    entityType: "bot", entityId: "bot_a", status: "canonical", displayName: "Bot A",
    color: "sky", avatar: "🤖", avatarRender: null, presentationResolved: true,
  });
  assert.equal(html.match(/grant-gold-seal/g)?.length, 1);
  assert.doesNotMatch(html, /grant-gold-ring/);
  assert.doesNotMatch(html.slice(html.indexOf("Bot A")), /grant-gold/);
  // The offset lives on the wrapper, never inside the mark's box.
  const markStart = html.indexOf("grant-gold-seal");
  const markBox = html.lastIndexOf("<span", markStart);
  assert.ok(markBox > html.indexOf('class="mt-4 shrink-0"'));
  assert.doesNotMatch(html.slice(markBox, html.indexOf("Bot A")), /\bmt-4\b/);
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

test("an accepted session boundary renders once before the exact prompt, including its real date", () => {
  const author = normalizeMessageAuthor({ entity_type: "user", entity_id: "fixture", display_name: "Person", status: "canonical" });
  const accepted = { ...message, sessionResumption: {
    turnId: "t", sessionId: "a", previousSessionId: "b", acceptedAt: 1793550000,
    sessionStartedAt: 1793000000, title: "Earlier <investigation>",
  } };
  const html = render(author, accepted);
  assert.equal(html.match(/data-session-resumption=/g)?.length, 1);
  assert.ok(html.indexOf("Resumed earlier session") < html.indexOf("hello"));
  assert.match(html, /Earlier &lt;investigation&gt;/);
  assert.match(html, /<time dateTime="2026-10-26T07:33:20.000Z"/);
  assert.doesNotMatch(render(author), /Resumed earlier session/);
  const undated = render(author, { ...accepted, sessionResumption: { ...accepted.sessionResumption, sessionStartedAt: null, title: null } });
  assert.match(undated, /Session a/);
  assert.doesNotMatch(undated, /<time/);
});

test("a person's bubble carries no grant mark", () => {
  const html = render({
    entityType: "user", entityId: "bot_a", status: "canonical", displayName: "Someone",
    color: null, avatar: null, avatarRender: null, presentationResolved: true,
  } as unknown as MessageAuthor);
  assert.doesNotMatch(html, /grant-gold/);
});
