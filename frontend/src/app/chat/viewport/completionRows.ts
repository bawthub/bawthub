import type { Message } from '../messageTypes';

export interface CompletionRow {
  message: Message;
  key: string;
  livePrompt?: Message;
}

/** View-only live row: never persist partial assistant messages in the store.
 * The prompt owns the reply slot, so terminal id/history reconciliation cannot
 * replace its mounted renderer. Duplicate replies still get distinct slots. */
export function completionRows(messages: readonly Message[], tailPromptIndex: number): CompletionRow[] {
  const users = new Map(messages.filter(m => m.role === 'user' && m.id).map(m => [m.id!, m.clientKey ?? m.id!]));
  const seen = new Map<string, number>();
  const rowKey = (message: Message, index: number) => {
    const source = message.role === 'assistant'
      ? message.replyToMessageId ?? (!message.localNotice && messages[index - 1]?.role === 'user' ? messages[index - 1].id : undefined)
      : undefined;
    const base = source ? `reply:${users.get(source) ?? source}` : `message:${message.clientKey ?? message.id ?? index}`;
    const ordinal = seen.get(base) ?? 0;
    seen.set(base, ordinal + 1);
    return `${base}:${ordinal}`;
  };
  const rows: CompletionRow[] = messages.map((message, i) => ({ message, key: rowKey(message, i) }));
  const prompt = messages[tailPromptIndex];
  if (prompt?.role === 'user' && prompt.id) {
    const message: Message = { id: `live-assistant:${prompt.id}`, role: 'assistant', content: '', replyToMessageId: prompt.id, timestamp: prompt.timestamp, animate: false };
    rows.push({ message, livePrompt: prompt, key: rowKey(message, messages.length) });
  }
  return rows;
}
