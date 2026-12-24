"use client";

import { useCallback, useEffect } from "react";
import { useMailbox } from "@/app/(app)/(dashboard)/playground/mailbox";
import { PlaygroundViewer } from "@/app/(app)/(dashboard)/playground/PlaygroundViewer";
import { usePathname } from "@/lib/routing";
import { useChatArtifactViewer } from "./openChatArtifact";

/** Shows the item opened from a chat card. Going to another page closes it. */
export default function ChatArtifactViewer() {
  const item = useChatArtifactViewer((state) => state.item);
  const close = useChatArtifactViewer((state) => state.close);
  const { refresh } = useMailbox();
  const pathname = usePathname();
  useEffect(() => close, [pathname, close]);
  const onClosed = useCallback(() => {
    close();
    refresh();
  }, [close, refresh]);
  if (!item) return null;
  return (
    <PlaygroundViewer key={item.opened.artifact.id} opened={item.opened} senderName={item.senderName}
      onClosed={onClosed} anchor={() => item.pane} />
  );
}
