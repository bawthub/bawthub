// Query strings for the chat history page. When a user is selected every
// request (history and the turn-log fallback) keeps that user's filter; an
// empty result shows the empty state instead of silently listing all users.
export function historyQueries(botId: string, userId: string, limit: number) {
  const history = new URLSearchParams({ botId, limit: String(limit) });
  const turnLogs = new URLSearchParams({ bot_id: botId, limit: String(Math.max(1, Math.ceil(limit / 2))) });
  if (userId) {
    history.set("user_id", userId);
    turnLogs.set("user_id", userId);
  }
  return { history: history.toString(), turnLogs: turnLogs.toString() };
}
