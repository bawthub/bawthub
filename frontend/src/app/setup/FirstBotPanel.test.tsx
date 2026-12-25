import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { EMPTY_DRAFT, FirstBotPanel } from "./FirstBotPanel";

function render(becomesCoordinator?: boolean) {
  const noop = () => undefined;
  const client = new QueryClient();
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(FirstBotPanel, {
      draft: EMPTY_DRAFT, onChange: noop, connectionIssue: null, onFixConnection: noop, onRecheck: noop, becomesCoordinator,
    })));
  client.clear(); // Its cache timers would keep the test process alive.
  return html;
}

test("a custom bot is said to be the coordinator only when it will become one", () => {
  assert.match(render(true), /This bot will be your coordinator/);
  assert.doesNotMatch(render(false), /coordinator/i);
  assert.doesNotMatch(render(), /coordinator/i);
});
