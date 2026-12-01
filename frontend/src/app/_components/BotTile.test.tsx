import React from "react";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { derivePalette } from "@/app/chat/botColors";
import { BotTile } from "./BotTile";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
after(() => queryClient.clear());

// TASK-1668: a tile with a context menu announces it on the focusable button.
const render = (menuExpanded?: boolean) => renderToStaticMarkup(
  <QueryClientProvider client={queryClient}>
    <BotTile name="Bot A" palette={derivePalette("#38bdf8")} isSelected={false} onSelect={() => {}} menuExpanded={menuExpanded} />
  </QueryClientProvider>,
);
const button = (html: string) => html.slice(html.indexOf("<button"), html.indexOf(">", html.indexOf("<button")) + 1);

test("menu semantics sit on the tile's button", () => {
  assert.match(button(render(false)), /aria-haspopup="menu"/);
  assert.match(button(render(false)), /aria-expanded="false"/);
  assert.match(button(render(true)), /aria-expanded="true"/);
});

test("a tile without a menu claims no popup", () => {
  assert.doesNotMatch(button(render()), /aria-haspopup|aria-expanded/);
});
