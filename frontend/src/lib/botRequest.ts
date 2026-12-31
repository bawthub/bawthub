/** A bot's tool asking this window to do something and say how it went (TASK-4515, TASK-4985). */
export interface BotRequest {
  request_id: string;
  bot_id: string;
  ts: number;
  expires_in: number;
}

export const isBotRequest = (value: unknown): value is BotRequest => {
  const v = value as Partial<BotRequest> | null;
  return !!v && typeof v.request_id === "string" && typeof v.bot_id === "string";
};

/** True only when the server took it: a request the tool gave up on changes nothing. */
export async function answerBotRequest(
  request: Pick<BotRequest, "request_id" | "bot_id">, body: { claimed: true } | { answer: unknown },
): Promise<boolean> {
  try {
    const response = await fetch(`/api/chat/proxy/v1/ui/call-setting/${encodeURIComponent(request.request_id)}/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bot_id: request.bot_id, ...body }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** False for a frame replayed after its lifetime (stream resume after sleep). */
export function isFresh(event: Pick<BotRequest, "ts" | "expires_in">, nowMs: number): boolean {
  if (typeof event.ts !== "number" || typeof event.expires_in !== "number") return false;
  return nowMs / 1000 - event.ts <= event.expires_in;
}
