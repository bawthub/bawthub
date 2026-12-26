import RouteSharedImages from "./RouteSharedImages";

// ChatUI lives in the parent layout (chat/layout.tsx) so it persists across
// bot-switch navigations, and BotShellLayout selects the URL's bot. This page
// renders nothing visible.
export default function ChatBotPage() {
  return <RouteSharedImages />;
}
