import BotShellLayout from "../../_botShell/BotShellLayout";

/**
 * Wraps every `/chat/[bot]/*` page in the per-bot shell — validates the slug
 * against the bot catalog, writes it to the saved-bot pref, and (in the new
 * routing world) is the *only* place that does either.
 */
export default function ChatBotLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return <BotShellLayout surface="chat">{children}</BotShellLayout>;
}
