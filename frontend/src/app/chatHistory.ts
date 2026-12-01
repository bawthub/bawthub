import { normalizeMessageAuthor, type MessageAuthor } from "./chat/messageAuthor";

export type ChatRole = "user" | "assistant" | "system";

export type ChatMessage = {
  role: ChatRole;
  content: string;
  author?: MessageAuthor;
  /** Call-local status, never written to canonical assistant history. */
  notice?: boolean;
};

export function voiceHistoryMessage(message: { role?: string; content?: string | null; author?: unknown }): ChatMessage | null {
  const role = message.role === "user" || message.role === "assistant" ? message.role : null;
  const content = typeof message.content === "string" ? message.content.trim() : "";
  if (!role || !content) return null;
  return { role, content, author: normalizeMessageAuthor(message.author) };
}

/** Combine adjacent fragments only when both role and actual speaker match. */
export const compressChatHistory = (
  chatHistory: ChatMessage[]
): ChatMessage[] => {
  const compressed: ChatMessage[] = [];
  for (const message of chatHistory) {
    if (
      compressed.length > 0 &&
      compressed[compressed.length - 1].role === message.role &&
      compressed[compressed.length - 1].notice === message.notice &&
      compressed[compressed.length - 1].author?.entityType === message.author?.entityType &&
      compressed[compressed.length - 1].author?.entityId === message.author?.entityId &&
      compressed[compressed.length - 1].author?.displayName === message.author?.displayName
    ) {
      compressed[compressed.length - 1].content += `\n${message.content}`;
    } else {
      compressed.push({ ...message });
    }
  }
  return compressed;
};
