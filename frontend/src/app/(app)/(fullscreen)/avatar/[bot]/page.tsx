"use client";

import BotShellLayout from "../../_botShell/BotShellLayout";
import AvatarPage from "../page";

/**
 * `/avatar` and `/avatar/<bot>`: the avatar viewer. Bot switchers go to
 * `/avatar/<bot>` (useNavigateToBot keeps the surface); plain `/avatar` shows the
 * bot already selected. BotShellLayout validates the slug, selects the bot, and
 * shows its not-found panel for unknown ones.
 */
export default function AvatarBotPage() {
  return (
    <BotShellLayout surface="avatar">
      <AvatarPage />
    </BotShellLayout>
  );
}
