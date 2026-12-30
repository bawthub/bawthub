"use client";

import { useState } from "react";
import dynamic from "@/lib/lazyImport";
import { LoadingPopup } from "@/lib/ui/LoadingPopup";
import { useAppActionStore } from "./appActionStore";

const MessageBotsDialog = dynamic(() => import("../(app)/(dashboard)/tasks/_components/MessageBotsDialog"), {
  preload: true,
  loading: ({ onClose }) => <LoadingPopup label="message bots" onClose={onClose} />,
});

const LimitsPopup = dynamic(() => import("./LimitsPopup"), {
  preload: true,
  loading: ({ onClose }) => <LoadingPopup label="limits" onClose={onClose} />,
});

function LoadingFeedback() {
  const open = useAppActionStore((state) => state.feedback !== null);
  const close = useAppActionStore((state) => state.closeFeedback);
  return open ? <LoadingPopup label="feedback" onClose={close} /> : null;
}
const FeedbackDialog = dynamic(() => import("../(app)/FeedbackDialog"), { preload: true, loading: () => <LoadingFeedback /> });

/** App-level surfaces opened by app actions, so they open from any page. */
export default function AppActionHost() {
  const messageBots = useAppActionStore((state) => state.messageBots);
  const closeMessageBots = useAppActionStore((state) => state.closeMessageBots);
  const feedbackOpen = useAppActionStore((state) => state.feedback !== null);
  const limitsOpen = useAppActionStore((state) => state.limitsOpen);
  const closeLimits = useAppActionStore((state) => state.closeLimits);
  const [feedbackUsed, setFeedbackUsed] = useState(false);
  if (feedbackOpen && !feedbackUsed) setFeedbackUsed(true);
  return (
    <>
      {messageBots && (
        <MessageBotsDialog key={messageBots.openId} initialMessage={messageBots.prefill} onClose={closeMessageBots} />
      )}
      {limitsOpen && <LimitsPopup onClose={closeLimits} />}
      {/* Stays mounted once opened: renders nothing while closed and keeps an unsent draft. */}
      {feedbackUsed && <FeedbackDialog />}
    </>
  );
}
