import { isStreamFailureWarning } from "@/lib/streamWarnings";

const ADMITTED = new Set(["chat.completion.queued", "chat.completion.in_flight"]);

export interface ChatCommandInput {
  botId: string;
  userId: string;
  content: string;
  /** Upper bound on waiting for admission; the command itself keeps running. */
  timeoutMs?: number;
}

/**
 * Send a chat command (e.g. "/new") and resolve once llm-bawt has durably
 * admitted it, not when it finishes. Admission puts it in the bot's FIFO
 * delivery queue, so work submitted afterwards runs after it. A completed
 * /new can take until the bot is idle, which must not hold up the caller.
 *
 * Returns true on admission or completion, false when the command failed or
 * admission did not arrive in time.
 */
export async function admitChatCommand(
  { botId, userId, content, timeoutMs = 15_000 }: ChatCommandInput,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // /api/chat negotiates llm-bawt's admission comment and relays it as a
    // data frame; the generic proxy forwards no negotiation headers.
    const response = await fetchImpl("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        messages: [{ role: "user", content }],
        botId,
        user: userId,
        augment_memory: false,
        extract_memory: false,
        include_summaries: false,
      }),
      signal: controller.signal,
    });
    if (!response.ok || !response.body) return false;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return true;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const data = line.slice(6);
          if (data === "[DONE]") return true;
          let payload: { object?: unknown; warnings?: unknown };
          try {
            payload = JSON.parse(data);
          } catch {
            continue;
          }
          if (typeof payload?.object === "string" && ADMITTED.has(payload.object)) return true;
          if (payload?.object === "service.warning" && Array.isArray(payload.warnings) &&
              payload.warnings.some(isStreamFailureWarning)) {
            return false;
          }
        }
      }
    } finally {
      // Stop observing; the admitted command is durable and keeps running.
      void reader.cancel().catch(() => {});
    }
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
