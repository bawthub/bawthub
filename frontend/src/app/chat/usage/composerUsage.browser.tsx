import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import ComposerStatusWidgets from "../ComposerStatusWidgets";
import { ChatStreamProvider } from "../stream/ChatStreamContext";
import { VoiceCallProvider } from "../../VoiceCallContext";
import { useChatStore } from "../useChatStore";
import type { Message, TokenUsage } from "../messageTypes";
import { handleTurnStart } from "../commitServerOriginatedTurn";
import { handleToolStart, handleToolEnd } from "../unifiedToolEventHandlers";
import { handleTurnComplete, handleSessionReset } from "../useUnifiedEventStream";
import { parseTurnUsageEvent } from "./turnUsageEvent";
import { clearBotLiveTurnUsage, publishLiveTurnUsage } from "./liveTurnUsage";

/** Isolated in-browser protocol replay. Never sends messages or mutates a DB. */
export function mountComposerUsageFixture(mobile: boolean) {
  const bot = `usage-fixture-${crypto.randomUUID()}`;
  const turn = `${bot}-turn`;
  const user = `${bot}-user`;
  const seed: TokenUsage = { input_tokens: 11200, cache_read_tokens: 0, cache_creation_tokens: 0, output_tokens: 0, total_cost_usd: 0, usage_status: "estimated" };
  let messages: Message[] = [
    { id: `${bot}-reset`, role: "assistant", content: "Reset", tokenUsage: seed },
    { id: user, role: "user", content: "Fixture task" },
  ];
  let active = true;
  let stamp = Date.now() / 1000;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("section");
  host.dataset.usageFixture = "";
  host.className = "fixed bottom-4 right-4 z-[90] rounded-xl bg-slate-900 p-3";
  document.body.append(host);
  const root = createRoot(host);
  const draw = () => flushSync(() => root.render(
    <MemoryRouter><QueryClientProvider client={client}><VoiceCallProvider><ChatStreamProvider>
      <ComposerStatusWidgets messages={messages} selectedBot={bot} isMobile={mobile} isTyping={false} turnActive={active} />
    </ChatStreamProvider></VoiceCallProvider></QueryClientProvider></MemoryRouter>,
  ));
  useChatStore.getState().setMessages(bot, messages);
  handleTurnStart({ _type: "turn_start", bot_id: bot, user_id: "fixture", turn_id: turn, trigger_message_id: user, role: "user", ts: stamp });
  draw();
  const usage = (total: number, ts = ++stamp) => {
    const parsed = parseTurnUsageEvent({ bot_id: bot, turn_id: turn, trigger_message_id: user, ts,
      token_usage: { input_tokens: 5000, cache_read_tokens: total - 5000, cache_creation_tokens: 0, output_tokens: 1234, usage_status: "partial" } });
    flushSync(() => { if (parsed) publishLiveTurnUsage(parsed); });
  };
  return {
    measure: usage,
    toolStart() {
      handleToolStart({ _type: "tool_event", event: "tool_start", iteration: 1, bot_id: bot, user_id: "fixture", turn_id: turn, trigger_message_id: user, call_id: "fixture-call", tool_use_id: "fixture-tool", tool_name: "Read", arguments: {}, ts: ++stamp });
      // Reproduce the activity/presentation transient independently of usage.
      active = false;
      draw();
    },
    toolEnd() {
      handleToolEnd({ _type: "tool_event", event: "tool_end", iteration: 1, bot_id: bot, user_id: "fixture", turn_id: turn, call_id: "fixture-call", tool_use_id: "fixture-tool", tool_name: "Read", result: "fixture", ts: ++stamp });
      active = true;
      draw();
    },
    complete() {
      handleTurnComplete({ _type: "turn_complete", bot_id: bot, user_id: "fixture", turn_id: turn, status: "completed", ts: ++stamp });
      active = false;
      draw(); // Intentionally stale local history: no final reply yet.
    },
    reset() {
      handleSessionReset({ _type: "session_reset", bot_id: bot, user_id: "fixture", text: "Reset", ts: ++stamp });
      messages = [{ id: `${bot}-reset2`, role: "assistant", content: "Reset", tokenUsage: seed }];
      draw();
    },
    cleanup() {
      root.unmount(); host.remove(); client.clear(); clearBotLiveTurnUsage(bot);
      useChatStore.setState((state) => {
        const bots = { ...state.bots }; delete bots[bot];
        const activeTurnsByBot = { ...state.activeTurnsByBot }; delete activeTurnsByBot[bot];
        return { bots, activeTurnsByBot };
      });
    },
  };
}
