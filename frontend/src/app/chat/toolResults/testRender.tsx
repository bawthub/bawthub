/** Shared static-render harness for tool-result tests. */

import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import type { ToolActivityCall } from "../activity/agentActivity";
import { ChatPaneBotContext } from "../chatPaneBot";

/** Plain static markup with a fresh QueryClient: tool cards read the shared complete-result query. */
export function staticMarkup(node: React.ReactNode): string {
  const client = new QueryClient();
  try {
    return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  } finally {
    client.clear();
  }
}

/** Streamed render with a fresh QueryClient, retained until async rendering settles. */
export async function streamMarkup(node: React.ReactNode) {
  const client = new QueryClient();
  try {
    const stream = await renderToReadableStream(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
    await stream.allReady;
    return stream;
  } finally {
    client.clear();
  }
}

export type Seed = [readonly unknown[], unknown][];

/** Static markup under a pane bot of `bot-x`, with query data seeded (an Error seeds a failed query). */
export function markup(node: React.ReactNode, seed: Seed = []): string {
  const client = new QueryClient();
  for (const [key, data] of seed) {
    if (data instanceof Error) {
      client.getQueryCache().build(client, { queryKey: key }).setState({ status: "error", error: data, fetchStatus: "idle" });
    } else {
      client.setQueryData(key, data);
    }
  }
  try {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ChatPaneBotContext.Provider value="bot-x">{node}</ChatPaneBotContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return html.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
  } finally {
    client.clear();
  }
}

export function call(name: string, result: unknown, args: unknown = {}, status: ToolActivityCall["status"] = "completed"): ToolActivityCall {
  return { key: name, name: `mcp__bawthub__${name}`, turnId: "t", messageId: "m", index: 1, iteration: 1,
    createdAt: "2026-10-20T10:00:00Z", status, arguments: args, result };
}
