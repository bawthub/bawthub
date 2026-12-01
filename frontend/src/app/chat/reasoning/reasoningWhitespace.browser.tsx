// Synthetic browser fixture: real reasoning surface, no chat/model/API connection.
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ReasoningSurface } from "../ReasoningLane";

export function mountReasoningWhitespaceFixture() {
  const host = document.createElement("main");
  host.style.cssText = "width:min(100% - 24px,540px);margin:24px auto;";
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  let reasoning = "";
  let live = true;
  const render = () => flushSync(() => root.render(
    <QueryClientProvider client={client}>
      <section className="floating-glass-surface floating-reasoning-window rounded-2xl p-3">
        <ReasoningSurface reasoning={reasoning} live={live} open variant="floating"
          floatingTitle="Fixture · Thinking" bodyMaxHeight={600} />
      </section>
    </QueryClientProvider>,
  ));
  render();
  return {
    append(chunk: string) { reasoning += chunk; render(); },
    replace(text: string) { reasoning = text; live = true; render(); },
    complete() { live = false; render(); },
    raw() { return reasoning; },
    unmount() { flushSync(() => root.unmount()); client.clear(); host.remove(); },
  };
}
