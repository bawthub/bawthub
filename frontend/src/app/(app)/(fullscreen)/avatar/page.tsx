"use client";

import dynamic from "@/lib/lazyImport";
import { useEffect } from "react";
import { useVoiceCall } from "@/app/VoiceCallContext";
import { useQuietBotMessages } from "@/lib/notifications/botMessages";

const AvatarViewer = dynamic(() => import("@/app/AvatarViewer"), {
  ssr: false,
  loading: () => (
    <div className="absolute inset-0 flex items-center justify-center">
      <div className="h-10 w-10 rounded-full border-2 border-cyan-400/30 border-t-cyan-400 animate-spin" />
    </div>
  ),
});

export default function AvatarPage() {
  const { setIsAvatarVisible } = useVoiceCall();
  useQuietBotMessages(true);

  // TASK-214: tell the voice WebSocket owner (useVoiceCallEngine) that the avatar is
  // visible. Cleanup on unmount flips it back to false so backend skips
  // animation work when the user navigates away.
  useEffect(() => {
    setIsAvatarVisible(true);
    return () => setIsAvatarVisible(false);
  }, [setIsAvatarVisible]);

  return (
    <div className="flex flex-col h-full">
      <AvatarViewer />
    </div>
  );
}
