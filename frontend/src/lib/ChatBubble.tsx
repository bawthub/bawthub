"use client";

import { RichMarkdown } from "./MarkdownRenderer";
import { getBubbleShapeClass, bubbleStyle, typingStyle } from "./botColorUtils";
import type { BotColorPalette } from "./botColorUtils";
import { prepareContent, hasMarkdownSyntax, hasWellFormedCodeSyntax } from "./chatUtils";

/**
 * Shared bubble shell for embedded project/task chats and detail overlays.
 * Main ChatUI intentionally uses AssistantTurn/MessageList because it owns
 * streaming, tool interleaving, transcript virtualization, and richer turn chrome.
 *
 * `compact` renders at smaller font / padding (for embedded chats).
 * The bubble uses `inline-block` so it shrinks to fit the text content.
 */

export interface ChatBubbleProps {
  content: string;
  role: "user" | "assistant";
  palette: BotColorPalette | null;
  /** Smaller variant for project / task chat embeds */
  compact?: boolean;
  isStreaming?: boolean;
  className?: string;
}

// ── Content class strings ────────────────────────────────

const TEXT_SHADOW = "[text-shadow:0_1px_0_rgba(0,0,0,0.35)]";
const BREAK = "break-words [overflow-wrap:anywhere]";
const FONT_SANS = "[font-family:var(--font-ui)]";

// Full-size (main /chat)
const ASSISTANT_CONTENT = `markdown-body chat-markdown ${BREAK} text-title leading-8 sm:text-subtitle sm:leading-9 font-medium text-white ${TEXT_SHADOW}`;
const USER_MD_CONTENT = `markdown-body chat-markdown ${BREAK} text-reading leading-[1.68] font-medium text-white ${TEXT_SHADOW}`;
const USER_PLAIN_CONTENT = `whitespace-pre-wrap ${BREAK} text-reading leading-[1.68] font-medium text-white ${TEXT_SHADOW} ${FONT_SANS}`;

// Compact (project / task chat)
const ASSISTANT_CONTENT_COMPACT = `markdown-body chat-markdown chat-compact ${BREAK} text-caption leading-relaxed font-medium text-white ${TEXT_SHADOW}`;
const USER_MD_CONTENT_COMPACT = `markdown-body chat-markdown chat-compact ${BREAK} text-caption leading-relaxed font-medium text-white ${TEXT_SHADOW}`;
const USER_PLAIN_CONTENT_COMPACT = `whitespace-pre-wrap ${BREAK} text-caption leading-relaxed font-medium text-white ${TEXT_SHADOW} ${FONT_SANS}`;

function contentClass(role: "user" | "assistant", hasMarkdown: boolean, compact: boolean): string {
  if (compact) {
    if (role === "assistant") return ASSISTANT_CONTENT_COMPACT;
    return hasMarkdown ? USER_MD_CONTENT_COMPACT : USER_PLAIN_CONTENT_COMPACT;
  }
  if (role === "assistant") return ASSISTANT_CONTENT;
  return hasMarkdown ? USER_MD_CONTENT : USER_PLAIN_CONTENT;
}

// ── Component ────────────────────────────────────────────

export default function ChatBubble({
  content,
  role,
  palette,
  compact = false,
  isStreaming,
  className,
}: ChatBubbleProps) {
  const isUser = role === "user";
  const processed = prepareContent(content);
  const useMarkdown = role === "assistant" || (hasMarkdownSyntax(processed) && hasWellFormedCodeSyntax(processed));
  const cls = contentClass(role, useMarkdown, compact);
  const bubbleWidthClass = compact ? "w-fit max-w-[min(100%,38rem)]" : "w-fit max-w-full";

  return (
    <div className={`${isUser ? "text-right" : "text-left"} ${className ?? ""}`}>
      <div
        className={`inline-block ${bubbleWidthClass} overflow-hidden ${
          compact ? "px-2.5 py-1.5" : "px-2.5 py-2 sm:px-3 sm:py-2.5"
        } ring-1 ring-inset ring-slate-950/45 ${getBubbleShapeClass(isUser)}`}
        style={bubbleStyle(palette, isUser)}
      >
        {useMarkdown ? (
          <RichMarkdown content={processed} className={cls} />
        ) : (
          <span className={`inline-block max-w-full ${cls}`}>
            {processed || (isStreaming ? "\u00A0" : "...")}
          </span>
        )}
        {isStreaming && (
          <span
            className={`inline-block ${compact ? "w-1.5 h-3" : "w-2 h-4"} ml-1 animate-blink`}
            style={typingStyle(palette, isUser)}
          />
        )}
      </div>
    </div>
  );
}
