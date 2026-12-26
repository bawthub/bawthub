import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

import { BOT_IDENTITY_SIZES } from "@/lib/bots/BotAvatar";
import { BotBadge } from "./BotBadge";
import { derivePalette } from "@/lib/botColorUtils";

test("four semantic avatar sizes increase from inline to hero", () => {
  assert.deepEqual(BOT_IDENTITY_SIZES, { hero: 64, card: 56, row: 40, inline: 32 });
  const queryClient = new QueryClient();
  for (const [size, avatarClass] of Object.entries({
    inline: "w-8 h-8",
    row: "w-10 h-10",
    card: "w-14 h-14",
    hero: "w-16 h-16",
  }) as [keyof typeof BOT_IDENTITY_SIZES, string][]) {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <BotBadge name="Codex" avatar="💤" palette={derivePalette("#0891b2")} size={size} />
      </QueryClientProvider>,
    );
    assert.ok(html.includes(avatarClass), `${size}: expected ${avatarClass}`);
    assert.ok(html.includes("Codex"), `${size}: name must accompany the avatar`);
  }
  queryClient.clear();
});

test("status and model never rely on a color pip alone", () => {
  const queryClient = new QueryClient();
  const html = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <BotBadge name="Nova" avatar="✨" palette={null} size="row" status="working" model="Opus 5.5" />
    </QueryClientProvider>,
  );
  assert.match(html, /Nova/);
  assert.match(html, /Working/);
  assert.match(html, /Opus 5\.5/);
  queryClient.clear();
});
