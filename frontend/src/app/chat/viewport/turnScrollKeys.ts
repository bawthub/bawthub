import type { Message } from '../useChatStore';

export interface TurnScrollKey { key?: string; liveAlias?: string }
/** Committed replies have UNIQUE identities. The source-user alias is used only
 * once to transfer a live anchor to its replacement, never as the durable key. */
export function turnScrollKeys(messages: readonly Message[]): TurnScrollKey[] {
  return messages.map((message, index) => {
    if (message.role === 'user') return { key: `live:${message.id}` };
    const source = message.replyToMessageId
      ?? (!message.localNotice && messages[index - 1]?.role === 'user' ? messages[index - 1].id : undefined);
    return { key: message.id, liveAlias: source ? `live:${source}` : undefined };
  });
}
