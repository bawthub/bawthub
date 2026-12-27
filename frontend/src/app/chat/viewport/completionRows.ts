import { replySourceId } from '../assistantFollowUps';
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
  const seen = new Map<string, number>();
  const rowKey = (all: readonly Message[], index: number) => {
    const message = all[index];
    const source = replySourceId(all, index);
    const base = source ? `reply:${source}` : `message:${message.id ?? index}`;
    const ordinal = seen.get(base) ?? 0;
    seen.set(base, ordinal + 1);
    return `${base}:${ordinal}`;
  };
  const rows: CompletionRow[] = messages.map((message, i) => ({ message, key: rowKey(messages, i) }));
  const prompt = messages[tailPromptIndex];
  if (prompt?.role === 'user' && prompt.id) {
    const message: Message = { id: `live-assistant:${prompt.id}`, role: 'assistant', content: '', replyToMessageId: prompt.id, timestamp: prompt.timestamp, animate: false };
    rows.push({ message, livePrompt: prompt, key: rowKey([...messages, message], messages.length) });
  }
  return rows;
}
