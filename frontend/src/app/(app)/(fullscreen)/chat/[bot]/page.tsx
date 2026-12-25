import RouteSharedImages from "./RouteSharedImages";

// Chat is a fully client-side interactive surface (Zustand store, websockets,
// streaming SSE). Skip static prerender — it would just fail and produces no
// useful HTML anyway.
export const dynamic = "force-dynamic";

// ChatUI lives in the parent layout (chat/layout.tsx) so it persists across
// bot-switch navigations, and BotShellLayout selects the URL's bot. This page
// renders nothing visible.
export default function ChatBotPage() {
  return <RouteSharedImages />;
}
