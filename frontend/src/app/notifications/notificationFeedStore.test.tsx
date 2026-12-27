import { mountTest } from "@/lib/testing/mountTest";
import { win } from "@/lib/testing/dom";
import { until } from "@/lib/testing/until";
import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { useNotificationFeed, useNotificationFeedSync } from "./notificationFeedStore";

function Bell() {
  useNotificationFeedSync();
  return <>{useNotificationFeed("sam").data?.items.map((row) => row.id).join()}</>;
}

test("a reload that arrives while the bell is reading makes it read again", async (t) => {
  const row = (id: string) => ({ id, botId: "a", turnId: id, title: id, body: null, createdAt: "2026-01-01T00:00:00Z", readAt: null });
  const answers: Array<(response: Response) => void> = [];
  t.mock.method(globalThis, "fetch", () => new Promise<Response>((resolve) => { answers.push(resolve); }));
  const answer = (index: number, id: string, asOf: number) =>
    answers[index](Response.json({ items: [row(id)], unreadByBot: {}, asOf }));

  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const { host } = await mountTest(<QueryClientProvider client={client}><Bell /></QueryClientProvider>);
  assert.equal(answers.length, 1);
  win.dispatchEvent(new win.CustomEvent("app:notification-changed", {
    detail: { _type: "notification_changed", user_id: "sam", at: 2_000, items: [], read: null, unread_by_bot: {}, reload: true },
  }));
  answer(0, "stale", 1_000);
  await until(() => answers.length > 1);
  assert.equal(answers.length, 2, "the first answer is older than the reload");
  answer(1, "fresh", 3_000);
  await until(() => host.textContent === "fresh");
  assert.equal(answers.length, 2);
  assert.equal(host.textContent, "fresh");
});
