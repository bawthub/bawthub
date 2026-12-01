import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import QuickContinuityControls from "./QuickContinuityControls";
import ComposerStatusWidgets from "./ComposerStatusWidgets";
import type { Message } from "./messageTypes";
import { ChatStreamProvider } from "./stream/ChatStreamContext";
import { VoiceCallProvider } from "../VoiceCallContext";

test("continuity uses one state-labelled button for every combination on both layouts", () => {
  for (const isMobile of [false, true]) {
    for (const [historyOn, summariesOn, label, tone] of [
      [false, false, "off", "text-white/60"],
      [false, true, "summaries only", "text-cyan-200"],
      [true, false, "recent messages only", "text-violet-200"],
      [true, true, "summaries and recent messages", "text-teal-200"],
    ] as const) {
      const html = renderToStaticMarkup(<QuickContinuityControls isMobile={isMobile} continuity={{ historyOn, summariesOn, isLoading: false, setHistory() {}, setSummaries() {}, toggleHistoryShortcut() {}, flushWrite: async () => {} }} />);
      assert.equal((html.match(/<button/g) ?? []).length, 1);
      assert.ok(html.includes(`aria-label="Continuity: ${label}"`));
      assert.ok(html.includes(tone));
      assert.ok(html.includes('aria-expanded="false"'));
    }
  }
});

for (const isMobile of [false, true]) {
  for (const turnActive of [false, true]) {
    test(`${isMobile ? "mobile" : "desktop"} context hides while typing and returns when cleared (${turnActive ? "active" : "idle"} turn)`, () => {
      const messages: Message[] = [{
        role: "assistant",
        content: "Done",
        timestamp: "2026-07-01T00:00:00Z",
        completedAt: 1782864000,
        tokenUsage: { input_tokens: 105000, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 10 },
      }];
      const render = (isTyping: boolean) => renderToStaticMarkup(
        <QueryClientProvider client={new QueryClient()}>
          <VoiceCallProvider><ChatStreamProvider>
            <ComposerStatusWidgets messages={messages} selectedBot="context-visibility-test" isMobile={isMobile} isTyping={isTyping} turnActive={turnActive} />
          </ChatStreamProvider></VoiceCallProvider>
        </QueryClientProvider>,
      );
      const visible = render(false);
      if (isMobile) {
        // TASK-2490: the one-row phone composer shows no usage rail; usage lives in the "…" menu.
        assert.equal(visible, "");
        assert.equal(render(true), "");
        return;
      }
      assert.ok(visible.includes('data-composer-widget-rail=""'));
      assert.ok(visible.includes("105.0k"));
      assert.doesNotMatch(visible, /cache[- ]expired|reuse window/i);
      assert.equal(render(true), "");
      assert.equal(render(false), visible);
    });
  }
}
