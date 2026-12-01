import { formatCompactContext } from "@/app/chat/composerStatusFormat";

export type RecipientContext = {
  bot_id: string;
  user_id: string;
  session_id: string | null;
  state: "healthy" | "warning" | "critical" | "unknown";
  resident_prompt_tokens: number | null;
  effective_ceiling_tokens: number | null;
  remaining_tokens: number | null;
  usage_ratio: number | null;
  usage_observed_at: string | null;
};

/** The endpoint scopes usage to the active conversation, not the last bot turn. */
export async function fetchRecipientContext(
  botId: string, userId: string, signal?: AbortSignal, request: typeof fetch = fetch,
): Promise<RecipientContext> {
  const query = new URLSearchParams({ bot_id: botId, user: userId });
  const response = await request(`/api/chat/proxy/v1/agent-context/health?${query}`, { cache: "no-store", signal });
  if (!response.ok) throw new Error("Context unavailable");
  const data = await response.json() as RecipientContext;
  if (!data || data.bot_id !== botId || data.user_id !== userId ||
      !["healthy", "warning", "critical", "unknown"].includes(data.state) ||
      !(data.session_id === null || typeof data.session_id === "string") ||
      ![data.resident_prompt_tokens, data.effective_ceiling_tokens, data.remaining_tokens, data.usage_ratio]
        .every(value => value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0))) {
    throw new Error("Context unavailable");
  }
  return data;
}

export function recipientContextText(data: RecipientContext): { usage: string; detail: string } {
  if (!data.session_id) return { usage: "No active conversation", detail: "Usage not reported" };
  const used = data.resident_prompt_tokens;
  const limit = data.effective_ceiling_tokens;
  if (used === null) return {
    usage: "Usage not reported",
    detail: limit ? `${formatCompactContext(limit)} token limit` : "Context limit unknown",
  };
  return {
    usage: `${formatCompactContext(used)}${limit ? ` / ${formatCompactContext(limit)}` : ""} tokens${data.usage_ratio !== null ? ` · ${Math.round(data.usage_ratio * 100)}% used` : ""}`,
    detail: data.remaining_tokens !== null
      ? `${formatCompactContext(data.remaining_tokens)} tokens remaining`
      : "Context limit unknown",
  };
}
