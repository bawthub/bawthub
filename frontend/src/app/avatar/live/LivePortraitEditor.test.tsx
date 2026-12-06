import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LivePortraitEditor } from "./LivePortraitEditor";
import type { AvatarHealth } from "./liveAvatarApi";

const render = (health: AvatarHealth) => {
  const client = new QueryClient();
  client.setQueryData(["avatar-live", "health"], health);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(LivePortraitEditor, { slug: "sample-bot" })));
};

test("the portrait field stays hidden while no avatar service is configured", () => {
  assert.equal(render({ configured: false }), "");
});

test("a configured service shows the bot's portrait with an upload control", () => {
  const html = render({ configured: true, reachable: true });
  assert.match(html, /Live avatar portrait/);
  assert.match(html, /src="\/api\/avatar-live\/portraits\/sample-bot\?v=0"/);
  assert.match(html, />Upload</);
  assert.doesNotMatch(html, />Remove</);
});
