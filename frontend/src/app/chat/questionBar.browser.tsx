// TASK-4298: the folded question bar always shows some of its question. On a
// phone and in a narrow split pane the bot's name, the countdown and the arrow
// share the line with it, and once left it no width at all (TASK-4283).
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PreferencesProvider } from "@/lib/preferences";
import { VoiceCallProvider } from "@/app/VoiceCallContext";
import DockedQuestion from "./DockedQuestion";
import { ChatStreamProvider } from "./stream/ChatStreamContext";
import { useChatStore } from "./useChatStore";

const frame = () => new Promise(requestAnimationFrame);
const QUESTION = "Which of the two kitchen light rules should I keep for the winter?";
/** Enough to read the first words of the question. */
const READABLE = 90;

async function measure(width: number, liveDeadline: string | null) {
  // The bar falls back to the slug as the name: a long one, the hard case.
  const bot = `harbor-lights-assistant-${crypto.randomUUID()}`;
  const host = document.createElement("div");
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${width}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  useChatStore.getState().setPendingQuestion(bot, {
    toolUseId: "q-1", toolName: "AskUserQuestion", turnId: "t-1", sessionKey: null, receivedAt: Date.now(), liveDeadline,
    arguments: { questions: [{ question: QUESTION, header: "Rule", multiSelect: false,
      options: [{ label: "Sunrise", description: "Follows the sun" }, { label: "Clock", description: "On at 7:00" }] }] },
  });
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  flushSync(() => root.render(<MemoryRouter><QueryClientProvider client={client}><PreferencesProvider><VoiceCallProvider>
    <ChatStreamProvider><DockedQuestion botId={bot} /></ChatStreamProvider></VoiceCallProvider></PreferencesProvider></QueryClientProvider></MemoryRouter>));
  for (let i = 0; i < 20; i++) await frame();
  const bar = host.querySelector<HTMLElement>('button[aria-haspopup="dialog"]')!;
  const text = [...bar.querySelectorAll<HTMLElement>("span")].find((el) => el.textContent === QUESTION)!;
  const [outer, inner] = [bar.getBoundingClientRect(), text.getBoundingClientRect()];
  const detail = { textWidth: Math.round(inner.width), barWidth: Math.round(outer.width) };
  const checks = {
    questionReadable: inner.width >= READABLE && inner.height > 0,
    insideTheBar: inner.left >= outer.left && inner.right <= outer.right && outer.right <= width,
    onOneLine: outer.height <= 60,
  };
  flushSync(() => root.unmount());
  client.clear();
  host.remove();
  useChatStore.getState().clearPendingQuestion(bot);
  return { name: `${width}px ${liveDeadline ? "counting down" : "waiting"}`, width, ok: Object.values(checks).every(Boolean), checks, detail };
}

export async function verifyQuestionBar() {
  const width = matchMedia("(min-width: 48rem)").matches ? 450 : 390;
  const results = [];
  for (const deadline of [null, new Date(Date.now() + 14 * 60_000).toISOString()]) results.push(await measure(width, deadline));
  return { ok: results.every((r) => r.ok), results };
}
