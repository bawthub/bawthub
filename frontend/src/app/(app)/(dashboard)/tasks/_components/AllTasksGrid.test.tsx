import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComponentProps } from "react";
import { BotCell } from "./AllTasksGrid";

type Props = ComponentProps<typeof BotCell>;

const context = {
  botBySlug: new Map([["helper", { slug: "helper", name: "Helper Bot", avatar: "🔧" }]]),
  colorMap: {},
  openTask: () => {},
} as unknown as Props["context"];

const cell = (field: string, data: object) => {
  const client = new QueryClient();
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <BotCell data={data as Props["data"]} colDef={{ field } as Props["colDef"]} context={context} />
    </QueryClientProvider>,
  );
  client.clear(); // cached queries hold cleanup timers that keep the process alive
  return html;
};

test("a bot whose name differs from its slug keeps its icon and isn't called deleted", () => {
  for (const html of [
    cell("agentBotId", { agentBotId: "helper", status: "QUEUED" }),
    cell("project.agentBotId", { agentBotId: null, project: { agentBotId: "helper" } }),
  ]) {
    assert.match(html, /Helper Bot/);
    assert.match(html, /🔧/);
    assert.doesNotMatch(html, /deleted/);
  }
});

test("an owner missing from the bot list still reads as deleted", () => {
  assert.match(cell("agentBotId", { agentBotId: "gone", status: "QUEUED" }), /gone.*\(deleted\)/);
});
