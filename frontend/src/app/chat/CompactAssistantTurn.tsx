"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import { emojiizeText, sanitizeMessageContent } from "@/lib/chatUtils";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { GroupedToolCards } from "./GroupedToolCards";
import { ResponseBoundary } from "./ResponseDivider";
import { ChildToolCallsContext } from "./toolMeta";
import { useChatPaneBot } from "./chatPaneBot";
import { pendingQuestionForCall } from "./questionResolution";
import { useChatStore } from "./useChatStore";
import type { TurnRenderItem, TurnModel } from "./turnModel";
import type { ResponseScope } from "./activity/llmResponses";

function CompactTurnItem({ item, streaming = false, followed = false, responseScope }: { item: TurnRenderItem; streaming?: boolean; followed?: boolean; responseScope?: ResponseScope }) {
  if (item.kind === "text") {
    return (
      <RichMarkdown
        content={emojiizeText(sanitizeMessageContent(item.text))}
        htmlCards="compact"
        streaming={streaming}
        className="markdown-body chat-markdown chat-compact break-words text-body font-medium leading-relaxed text-white/90 [overflow-wrap:anywhere] [text-shadow:0_1px_0_rgba(0,0,0,0.35)] [&_p]:m-0"
      />
    );
  }

  if (item.kind === "toolrun") {
    return (
      <GroupedToolCards
        items={item.calls}
        getName={(entry) => entry.call.name}
        getKey={(entry) => entry.key}
        getCall={(entry) => entry.call}
        responseScope={responseScope}
        minimalDivider={() => true}
        followed={followed}
        renderCard={({ call }, cardFollowed) => (
          <ClaudeToolCallCard
            call={call}
            defaultExpanded={false}
            groupViewLevel="minimal"
            followed={cardFollowed}
          />
        )}
      />
    );
  }

  if (item.kind === "question") {
    // Compact cards keep the ask as its tool card, whose bar opens the picker.
    return (
      <>
        <ResponseBoundary call={item.call} scope={responseScope} minimal />
        <ClaudeToolCallCard call={item.call} defaultExpanded={false} groupViewLevel="minimal" />
      </>
    );
  }

  if (item.kind === "agentReport" || item.kind === "compaction" || item.kind === "narration") return null;

  return (
    <p className="text-label leading-relaxed text-white/70">
      {item.interrupt.message.content || "User steering message"}
    </p>
  );
}

export default function CompactAssistantTurn({
  model,
  loading = false,
  streaming = false,
  fillContainer = false,
}: {
  model: TurnModel | null;
  loading?: boolean;
  streaming?: boolean;
  /** When true, the component fills its parent's height (flex column) and the
   *  scroll region grows to consume leftover space instead of using max-h-56.
   *  Used by the Relay grid so cards fit their cell without clipping. */
  fillContainer?: boolean;
}) {
  const [showTools, setShowTools] = useState(false);
  const followTailRef = useRef(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const items = useMemo(() => model?.items ?? [], [model]);
  const toolCount = useMemo(
    () => items.reduce((count, item) =>
      count + (item.kind === "toolrun" ? item.calls.length : item.kind === "question" ? 1 : 0), 0),
    [items],
  );
  const paneBot = useChatPaneBot() ?? "";
  const openQuestions = useChatStore((s) => s.pendingQuestionsByBot[paneBot]);
  const visibleItems = useMemo(
    // Agent reports and compactions are a full-chat surface; compact cards keep the Agent
    // card's own response cap instead. An open question shows even with tools off.
    () => items.filter((item) => item.kind !== "agentReport" && item.kind !== "compaction" &&
      (showTools || (item.kind === "question" ? !!pendingQuestionForCall(item.call, openQuestions) : item.kind !== "toolrun"))),
    [items, showTools, openQuestions],
  );
  const hasModel = !!model && items.length > 0;

  useEffect(() => {
    const pane = scrollRef.current;
    const content = contentRef.current;
    if (!pane || !content) return;

    // Auto-scroll to bottom whenever content size changes AND the user hasn't
    // manually scrolled up. This covers three cases in one:
    //   - streaming: tail-follow live deltas
    //   - initial mount of a settled turn: land on the newest text, not the top
    //   - tool toggle causing height change: keep the bottom visible
    // `followTailRef` flips to false via onScroll when the user scrolls away,
    // so this never fights the reader.
    const followIfNeeded = () => {
      if (followTailRef.current) {
        pane.scrollTo({ top: pane.scrollHeight });
      }
    };
    followIfNeeded();

    const observer = new ResizeObserver(followIfNeeded);
    observer.observe(content);
    return () => observer.disconnect();
  }, [streaming, hasModel, showTools]);

  if (loading) {
    return (
      <div className="flex h-8 items-center gap-2 border-t border-black/40 bg-black/30 px-3 text-caption font-semibold uppercase tracking-[0.12em] text-white/40 shadow-[inset_0_1px_0_0_rgba(0,0,0,0.45)]">
        <Loader2 className="h-3 w-3 animate-spin" />
        Loading turn…
      </div>
    );
  }

  if (!model || items.length === 0) {
    if (!streaming) return null;
    return (
      <div className="flex h-8 items-center gap-2 border-t border-black/40 bg-black/30 px-3 text-caption font-semibold uppercase tracking-[0.12em] text-white/50 shadow-[inset_0_1px_0_0_rgba(0,0,0,0.45)]">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400 motion-reduce:animate-none" />
        Bot turn in progress…
      </div>
    );
  }

  return (
    <ChildToolCallsContext.Provider value={model.childrenByParent}>
      <div
        className={`border-t border-black/40 bg-black/30 shadow-[inset_0_1px_0_0_rgba(0,0,0,0.45)] ${
          fillContainer ? "flex flex-1 min-h-0 flex-col" : ""
        }`}
      >
        <div className="flex h-8 shrink-0 items-center gap-2 px-3">
          <span className="text-caption font-semibold uppercase tracking-[0.12em] text-white/45">
            {streaming ? "Live response" : "Response"}
          </span>
          {streaming && (
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-emerald-400 motion-reduce:animate-none" />
          )}
          <div className="flex-1" />
          {toolCount > 0 && (
            <button
              type="button"
              aria-pressed={showTools}
              aria-label={`${showTools ? "Hide" : "Show"} ${toolCount} tool call${toolCount === 1 ? "" : "s"}`}
              title={`${showTools ? "Hide" : "Show"} ${toolCount} tool call${toolCount === 1 ? "" : "s"}`}
              onClick={(event) => {
                event.stopPropagation();
                setShowTools((current) => !current);
              }}
              className={`inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-caption font-semibold transition-colors active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 ${
                showTools
                  ? "bg-cyan-300/10 text-cyan-100/80 hover:bg-cyan-300/15"
                  : "bg-white/[0.04] text-white/45 hover:bg-white/[0.08] hover:text-white/65"
              }`}
            >
              {showTools ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
              <span>Tools {showTools ? "on" : "off"} · {toolCount}</span>
            </button>
          )}
        </div>

        <div
          ref={scrollRef}
          className={`scrollbar-thin overflow-y-auto overscroll-contain px-3 pb-2 ${
            fillContainer ? "flex-1 min-h-0" : "max-h-56"
          }`}
          tabIndex={0}
          role="region"
          aria-label="Assistant response"
          onWheel={(event) => event.stopPropagation()}
          onScroll={(event) => {
            const pane = event.currentTarget;
            followTailRef.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 24;
          }}
        >
          {/* Chat-style bottom anchor: when content is shorter than the pane,
              `min-h-full flex flex-col justify-end` pins it to the bottom so a
              fresh short reply sits where the eye expects it. When content
              overflows, this reverts to normal top-down flow inside the
              scrollable pane and tail-follow keeps us at the bottom. */}
          <div
            ref={contentRef}
            className={`space-y-2 ${fillContainer ? "flex min-h-full flex-col justify-end" : ""}`}
          >
            {visibleItems.map((item, index) => (
              <CompactTurnItem key={`${item.kind}-${item.start}-${index}`} item={item} responseScope={model.responseScope} followed={index < visibleItems.length - 1} streaming={streaming && index === visibleItems.length - 1} />
            ))}
          </div>
        </div>
      </div>
    </ChildToolCallsContext.Provider>
  );
}
