import React from "react";
import type { MessageAttachment } from "./useChatStore";
import ImageLightbox from "./ImageLightbox";
import LinkToTaskModal from "@/app/tasks/link/LinkToTaskModal";
import { useLinkTaskModalStore } from "@/app/tasks/link/useLinkTaskModalStore";
import QuickSystemPromptEditor from "./QuickSystemPromptEditor";
import PersonaSwitcher from "./PersonaSwitcher";

interface ChatDialogsProps {
  lightbox: { attachments: MessageAttachment[]; index: number } | null;
  closeLightbox: () => void;
  linkTurnParams: ReturnType<typeof useLinkTaskModalStore.getState>["linkTurn"];
  activeTaskBinding: string | null;
  closeLinkTurn: () => void;
  systemPromptEditorOpen: boolean;
  setSystemPromptEditorOpen: React.Dispatch<React.SetStateAction<boolean>>;
  personaSwitcherOpen: boolean;
  setPersonaSwitcherOpen: React.Dispatch<React.SetStateAction<boolean>>;
  selectedBot: string;
  botName: string;
  isAgentBot: boolean;
  onBotsChanged: () => void;
  onPersonaSwitched: () => void;
}

/** Dialog chrome lives apart from ChatUI's hook-and-layout orchestration. */
export default function ChatDialogs({
  lightbox, closeLightbox, linkTurnParams, activeTaskBinding, closeLinkTurn,
  systemPromptEditorOpen, setSystemPromptEditorOpen, personaSwitcherOpen,
  setPersonaSwitcherOpen, selectedBot, botName, isAgentBot, onBotsChanged,
  onPersonaSwitched,
}: ChatDialogsProps) {
  return (
    <>
      {lightbox && (
        <ImageLightbox attachments={lightbox.attachments} index={lightbox.index} onClose={closeLightbox} />
      )}
      {linkTurnParams && linkTurnParams.botId === selectedBot && (
        <LinkToTaskModal
          mode="link-turn"
          sessionId={linkTurnParams.sessionId}
          botId={linkTurnParams.botId}
          triggerMessageId={linkTurnParams.triggerMessageId}
          turnId={linkTurnParams.turnId}
          initialTaskRef={linkTurnParams.initialTaskRef ?? activeTaskBinding}
          onClose={closeLinkTurn}
        />
      )}
      {systemPromptEditorOpen && selectedBot && (
        <QuickSystemPromptEditor
          key={selectedBot}
          selectedBot={selectedBot}
          botName={botName}
          isAgentBot={isAgentBot}
          onClose={() => setSystemPromptEditorOpen(false)}
          onSaved={onBotsChanged}
        />
      )}
      {personaSwitcherOpen && selectedBot && (
        <PersonaSwitcher
          key={selectedBot}
          selectedBot={selectedBot}
          botName={botName}
          isAgentBot={isAgentBot}
          onClose={() => setPersonaSwitcherOpen(false)}
          onChanged={onBotsChanged}
          onSwitched={onPersonaSwitched}
        />
      )}
    </>
  );
}
