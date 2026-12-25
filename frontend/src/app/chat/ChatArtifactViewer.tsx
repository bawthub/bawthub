"use client";

import { useCallback, useEffect } from "react";
import { useMailbox } from "@/app/(app)/(dashboard)/playground/mailbox";
import dynamic from "@/lib/lazyImport";
import { usePathname } from "@/lib/routing";
import { LoadingPopup } from "@/lib/ui/LoadingPopup";
import { useChatArtifactViewer } from "./openChatArtifact";

const PlaygroundViewer = dynamic(
  async () => ({ default: (await import("@/app/(app)/(dashboard)/playground/PlaygroundViewer")).PlaygroundViewer }),
  { preload: true, loading: ({ onClosed }) => <LoadingPopup label="Playground item" onClose={onClosed} /> },
);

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
