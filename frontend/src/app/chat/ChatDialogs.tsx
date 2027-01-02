import React from "react";
import type { MessageAttachment } from "./useChatStore";
import ImageLightbox from "./ImageLightbox";
import LinkToTaskModal from "@/app/tasks/link/LinkToTaskModal";
import { useLinkTaskModalStore } from "@/app/tasks/link/useLinkTaskModalStore";
import QuickSystemPromptEditor from "./QuickSystemPromptEditor";
import PersonaSwitcher from "./PersonaSwitcher";
import { Button } from "@/lib/ui";
import { PopupShell } from "@/lib/ui/PopupShell";
import { ADMIN_ONLY_INSTRUCTIONS, useIsAdmin } from "@/lib/useIsAdmin";

interface ChatDialogsProps {
  lightbox: { attachments: MessageAttachment[]; index: number } | null;
  closeLightbox: () => void;
  linkTurnParams: ReturnType<typeof useLinkTaskModalStore.getState>["linkTurn"];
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

/** In place of an editor for instructions the server keeps from this person (TASK-4325). */
function AdminOnlyDialog({ title, botName, onClose }: { title: string; botName: string; onClose: () => void }) {
  return (
    <PopupShell label={title} onClose={onClose} presentation="sheet" overlayClassName="bg-black/55 backdrop-blur-sm">
      <div className="space-y-3 p-4">
        <h2 className="text-body font-semibold text-white/90">{title} <span className="font-normal text-white/60">· {botName}</span></h2>
        <p className="text-body text-white/70">{ADMIN_ONLY_INSTRUCTIONS}</p>
        <div className="flex justify-end"><Button variant="secondary" className="min-h-11" onClick={onClose}>Close</Button></div>
      </div>
    </PopupShell>
  );
}

/** Dialog chrome lives apart from ChatUI's hook-and-layout orchestration. */
export default function ChatDialogs({
  lightbox, closeLightbox, linkTurnParams, closeLinkTurn,
  systemPromptEditorOpen, setSystemPromptEditorOpen, personaSwitcherOpen,
  setPersonaSwitcherOpen, selectedBot, botName, isAgentBot, onBotsChanged,
  onPersonaSwitched,
}: ChatDialogsProps) {
  const isAdmin = useIsAdmin();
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
          onClose={closeLinkTurn}
        />
      )}
      {!isAdmin && systemPromptEditorOpen && selectedBot && (
        <AdminOnlyDialog title="System message" botName={botName} onClose={() => setSystemPromptEditorOpen(false)} />
      )}
      {!isAdmin && personaSwitcherOpen && selectedBot && (
        <AdminOnlyDialog title="Persona" botName={botName} onClose={() => setPersonaSwitcherOpen(false)} />
      )}
      {isAdmin && systemPromptEditorOpen && selectedBot && (
        <QuickSystemPromptEditor
          key={selectedBot}
          selectedBot={selectedBot}
          botName={botName}
          isAgentBot={isAgentBot}
          onClose={() => setSystemPromptEditorOpen(false)}
          onSaved={onBotsChanged}
        />
      )}
      {isAdmin && personaSwitcherOpen && selectedBot && (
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
