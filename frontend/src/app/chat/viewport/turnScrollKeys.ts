import type { Message } from '../useChatStore';

export interface TurnScrollKey { key?: string; liveAlias?: string }
/** Committed replies have UNIQUE identities. The source-user alias is used only
 * once to transfer a live anchor to its replacement, never as the durable key. */
export function turnScrollKeys(messages: readonly Message[]): TurnScrollKey[] {
  const users = new Map(messages.filter(m => m.role === 'user').map(m => [m.id, m.clientKey ?? m.id]));
  return messages.map((message, index) => {
    if (message.role === 'user') return { key: `live:${message.clientKey ?? message.id}` };
    const source = message.replyToMessageId
      ? users.get(message.replyToMessageId) ?? message.replyToMessageId
      : !message.localNotice && messages[index - 1]?.role === 'user' ? users.get(messages[index - 1].id) : undefined;
    return { key: message.clientKey ?? message.id, liveAlias: source ? `live:${source}` : undefined };
  });
}
