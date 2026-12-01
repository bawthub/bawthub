import BotFromRoute from "./BotFromRoute";

// Chat is a fully client-side interactive surface (Zustand store, websockets,
// streaming SSE). Skip static prerender — it would just fail and produces no
// useful HTML anyway.
export const dynamic = "force-dynamic";

// ChatUI lives in the parent layout (chat/layout.tsx) so it persists across
// bot-switch navigations. This page only renders BotFromRoute, which syncs
// the URL param into the store and renders nothing visible.
export default function ChatBotPage() {
  return <BotFromRoute />;
}
