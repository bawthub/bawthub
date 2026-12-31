"use client";

import { useCallback, useState } from "react";
import dynamic from "@/lib/lazyImport";
import type { SurfaceName } from "@/lib/appActionTypes";
import { LoadingPopup } from "@/lib/ui/LoadingPopup";
import { useAppActionStore, type OpenSurface } from "./appActionStore";

const MessageBotsDialog = dynamic(() => import("../(app)/(dashboard)/tasks/_components/MessageBotsDialog"), {
  preload: true,
  loading: ({ onClose }) => <LoadingPopup label="message bots" onClose={onClose} />,
});

const LimitsPopup = dynamic(() => import("./LimitsPopup"), {
  preload: true,
  loading: ({ onClose }) => <LoadingPopup label="limits" onClose={onClose} />,
});

function useSurface(surface: SurfaceName): [OpenSurface | undefined, () => void] {
  const open = useAppActionStore((state) => state.surfaces[surface]);
  const close = useAppActionStore((state) => state.close);
  return [open, useCallback(() => close(surface), [close, surface])];
}

function LoadingFeedback() {
  const [open, close] = useSurface("feedback");
  return open ? <LoadingPopup label="feedback" onClose={close} /> : null;
}
const FeedbackDialog = dynamic(() => import("../(app)/FeedbackDialog"), { preload: true, loading: () => <LoadingFeedback /> });

/** App-level surfaces opened by app actions, so they open from any page. The ones about a chat's bot are in `ChatActionPopups`. */
export default function AppActionHost() {
  const [messageBots, closeMessageBots] = useSurface("message-bots");
  const [feedback] = useSurface("feedback");
  const [limits, closeLimits] = useSurface("limits");
  const [feedbackUsed, setFeedbackUsed] = useState(false);
  if (feedback && !feedbackUsed) setFeedbackUsed(true);
  return (
    <>
      {messageBots && (
        <MessageBotsDialog key={messageBots.openId} initialMessage={messageBots.prefill} onClose={closeMessageBots} />
      )}
      {limits && <LimitsPopup onClose={closeLimits} />}
      {/* Stays mounted once opened: renders nothing while closed and keeps an unsent draft. */}
      {feedbackUsed && <FeedbackDialog />}
    </>
  );
}
