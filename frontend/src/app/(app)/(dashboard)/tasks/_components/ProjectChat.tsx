"use client";

import { memo, useState, useRef, useEffect, useCallback } from "react";
import { Send, Loader2, MessageSquare, Bot, ChevronDown } from "lucide-react";
import { useBotBySlug } from "@/lib/useBots";
import { useBotColors } from "@/lib/bots/useBotColors";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import ChatBubble from "@/lib/ChatBubble";
import type { AgentProject } from "@/app/tasks/api";
import type { ProjectChatPromptProject } from "@/app/tasks/projectChatPrompt";
import { useChatStreamSummary } from "@/app/chat/stream/ChatStreamContext";
import { useActiveBotStream } from "@/app/chat/useMessageStreamState";
import { useProjectChat } from "./useProjectChat";
import { Notice } from "@/lib/ui/Notice";

interface ProjectChatProps {
  project: ProjectChatPromptProject & Pick<AgentProject, "id" | "agentBotId">;
}

export default function ProjectChat({ project }: ProjectChatProps) {
  const botId = project.agentBotId;
  const { bot } = useBotBySlug(botId);
  const colorMap = useBotColors();
  const palette = bot ? getPalette(colorMap, bot.color) : null;
  const {
    messages,
    isSending,
    isLoadingHistory,
    isLoadingOlder,
    hasMore,
    error,
    selectedUser,
    sendMessage,
    loadOlderMessages,
  } = useProjectChat(project, botId);
  const [input, setInput] = useState("");
  const [open, setOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const restoreScrollHeightRef = useRef<number | null>(null);

  const snapToBottom = useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, []);

  // Auto-open when this window starts a turn (e.g. from Plan button), not when
  // the bot is busy with someone else's. We detect the edge during render (not
  // via useEffect → setState) to avoid the cascading render flagged by
  // react-hooks/set-state-in-effect.
  const startedHere = useChatStreamSummary().streamingBotIds.has(botId ?? "");
  const [prevStartedHere, setPrevStartedHere] = useState(startedHere);
  if (prevStartedHere !== startedHere) {
    setPrevStartedHere(startedHere);
    if (startedHere) setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    stickToBottomRef.current = true;
    requestAnimationFrame(() => {
      snapToBottom();
      requestAnimationFrame(snapToBottom);
    });
  }, [open, snapToBottom]);

  useEffect(() => {
    stickToBottomRef.current = true;
  }, [botId, selectedUser, project.id]);

  useEffect(() => {
    if (!open || isLoadingOlder || !stickToBottomRef.current) return;
    requestAnimationFrame(() => {
      snapToBottom();
    });
  }, [messages, open, isLoadingOlder, snapToBottom]);

  const followReply = useCallback(() => {
    if (stickToBottomRef.current) requestAnimationFrame(snapToBottom);
  }, [snapToBottom]);

  const handleScroll = useCallback(() => {
    const node = scrollRef.current;
    if (!node) return;

    const distanceFromBottom = node.scrollHeight - node.scrollTop - node.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 48;

    if (
      node.scrollTop > 24 ||
      !hasMore ||
      isLoadingHistory ||
      isLoadingOlder ||
      restoreScrollHeightRef.current !== null
    ) {
      return;
    }

    restoreScrollHeightRef.current = node.scrollHeight;

    void loadOlderMessages()
      .then((loadedCount) => {
        if (loadedCount === 0) {
          restoreScrollHeightRef.current = null;
          return;
        }

        requestAnimationFrame(() => {
          const container = scrollRef.current;
          const previousHeight = restoreScrollHeightRef.current;
          restoreScrollHeightRef.current = null;
          if (!container || previousHeight === null) return;
          const nextHeight = container.scrollHeight;
          container.scrollTop += nextHeight - previousHeight;
        });
      })
      .catch(() => {
        restoreScrollHeightRef.current = null;
      });
  }, [hasMore, isLoadingHistory, isLoadingOlder, loadOlderMessages]);

  const handleSend = () => {
    const draft = input.trim();
    if (!draft || isSending) return;
    void sendMessage(draft).then((sent) => {
      if (sent) setInput("");
    });
  };

  if (!botId) {
    return (
      <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-5 text-center">
        <Bot className="h-5 w-5 text-white/20 mx-auto mb-2" />
        <p className="text-caption text-white/35">
          Assign a project bot above to enable chat
        </p>
      </div>
    );
  }

  if (!selectedUser) {
    return (
      <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-5 text-center">
        <MessageSquare className="h-5 w-5 text-white/20 mx-auto mb-2" />
        <p className="text-caption text-white/35">
          Select a user in the nav to use shared chat history for {bot?.name ?? project.name}
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.02] overflow-hidden">
      {/* ── Header (clickable to toggle) ── */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 px-3 py-2 border-b border-white/6 hover:bg-white/[0.03] transition-colors cursor-pointer"
      >
        <MessageSquare className="h-3 w-3 text-violet-400" />
        <span className="text-caption font-semibold text-white/50 uppercase tracking-wider">
          Shared Chat
        </span>
        {!open && messages.length > 0 && (
          <span className="text-caption text-white/25">
            ({messages.length} message{messages.length !== 1 ? "s" : ""})
          </span>
        )}
        {bot && (
          <span className="ml-auto inline-flex items-center gap-1.5 text-caption text-white/40">
            <BotAvatar avatar={bot.avatar} palette={palette} size="xs" />
            {bot.name} · {selectedUser}
          </span>
        )}
        <ChevronDown
          className={`h-3 w-3 text-white/30 transition-transform ${open ? "rotate-0" : "-rotate-90"}`}
        />
      </button>

      {open && (
        <>
          {/* ── Messages ── */}
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            className="px-3 py-2 space-y-2.5 max-h-[300px] overflow-y-auto min-h-[60px]"
          >
            {isLoadingOlder && (
              <div className="flex items-center justify-center gap-1.5 py-1 text-caption text-white/30">
                <Loader2 className="h-3 w-3 animate-spin" />
                Loading older messages...
              </div>
            )}

            {isLoadingHistory && messages.length === 0 && (
              <div className="flex items-center justify-center gap-2 py-3 text-caption text-white/35">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Loading shared history...
              </div>
            )}

            {!isLoadingHistory && messages.length === 0 && (
              <p className="text-caption text-white/25 text-center py-3 italic">
                Ask {bot?.name ?? "the bot"} about {project.name}
              </p>
            )}

            {messages.map((msg) => (
              <ProjectChatBubble key={msg.id} role={msg.role === "user" ? "user" : "assistant"} content={msg.content} bot={bot} palette={palette} />
            ))}
            <LiveReply botId={botId} bot={bot} palette={palette} onGrow={followReply} />

            {error && (
              <Notice tone="error" size="sm">
                {error}
              </Notice>
            )}
          </div>

          {/* ── Input ── */}
          <div className="flex items-center gap-2 px-3 py-2.5 border-t border-white/6">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && handleSend()}
              placeholder={`Message ${bot?.name ?? "bot"}...`}
              disabled={isSending || !selectedUser}
              className="flex-1 rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-caption text-white placeholder:text-white/25 focus:border-violet-400/30 focus:outline-none disabled:opacity-50"
            />
            <button
              type="button"
              onClick={handleSend}
              disabled={!input.trim() || isSending || !selectedUser}
              className="inline-flex items-center justify-center rounded-lg px-2.5 py-1.5 transition disabled:opacity-30"
              style={
                palette
                  ? {
                      background: `linear-gradient(135deg, ${palette.avatarFrom}30, ${palette.avatarTo}40)`,
                      border: `1px solid ${palette.avatarFrom}40`,
                      color: palette.accentColor,
                    }
                  : {
                      background: "rgba(255,255,255,0.06)",
                      border: "1px solid rgba(255,255,255,0.1)",
                      color: "rgba(255,255,255,0.5)",
                    }
              }
            >
              {isSending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** The reply being written. It alone re-renders as the text arrives. */
function LiveReply({ botId, bot, palette, onGrow }: Omit<BubbleProps, "role" | "content" | "isStreaming"> & {
  botId: string;
  onGrow: () => void;
}) {
  const { isStreaming, content } = useActiveBotStream(botId);
  useEffect(() => { if (isStreaming) onGrow(); }, [isStreaming, content, onGrow]);
  return isStreaming ? <ProjectChatBubble role="assistant" content={content} bot={bot} palette={palette} isStreaming /> : null;
}

/* ─── Chat bubble wrapper ─────────────────────────────── */

interface BubbleProps {
  role: "user" | "assistant";
  content: string;
  bot: { avatar?: string | null; name: string } | null;
  palette: ReturnType<typeof getPalette> | null;
  isStreaming?: boolean;
}

const ProjectChatBubble = memo(function ProjectChatBubble({ role, content, bot, palette, isStreaming }: BubbleProps) {
  if (role === "user") {
    return (
      <div className="flex justify-end max-w-[90%] ml-auto">
        <ChatBubble content={content} role="user" palette={palette} compact />
      </div>
    );
  }

  return (
    <div className="flex gap-2 items-start">
      {bot && (
        <div className="shrink-0 mt-0.5">
          <BotAvatar avatar={bot.avatar} palette={palette} size="sm" />
        </div>
      )}
      <div className="min-w-0 max-w-[90%]">
        <ChatBubble content={content} role="assistant" palette={palette} compact isStreaming={isStreaming} />
      </div>
    </div>
  );
});
