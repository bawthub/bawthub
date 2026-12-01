"use client";

import MessageBotsDialog from "../(app)/(dashboard)/tasks/_components/MessageBotsDialog";
import FeedbackDialog from "../(app)/FeedbackDialog";
import { useAppActionStore } from "./appActionStore";

/** App-level surfaces opened by app actions, so they open from any page. */
export default function AppActionHost() {
  const messageBots = useAppActionStore((state) => state.messageBots);
  const closeMessageBots = useAppActionStore((state) => state.closeMessageBots);
  return (
    <>
      {messageBots && (
        <MessageBotsDialog key={messageBots.openId} initialMessage={messageBots.prefill} onClose={closeMessageBots} />
      )}
      {/* Always mounted: renders nothing while closed and keeps an unsent draft. */}
      <FeedbackDialog />
    </>
  );
}
