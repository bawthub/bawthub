import type { ToolActivityCall } from "./activity/agentActivity";
import { fetchCompleteToolResult } from "./activity/toolResultApi";
import { isMcpStyleToolName, normalizeToolName } from "./toolPresentation";

export interface InterBotSendReceipt {
  deliveryId: string;
  senderBotId: string;
  targetBotId: string;
  duplicate: boolean;
  replyMode: "async" | "waited";
  answerReturned: boolean;
}

export interface InterBotReplyView {
  delivery_id: string;
  sender_bot_id: string;
  target_bot_id: string;
  status: "QUEUED" | "STEERING" | "DISPATCHING" | "DELIVERED" | "FAILED" | "CANCELLED";
  delivery_mode: string | null;
  reply_mode: "async" | "waited";
  retry_delivery_id?: string;
  reply_status: "pending" | "answered" | "unattributed" | "unresolved" | "unavailable";
  reply_text: string | null;
  target_message_id: string | null;
  target_session_id: string | null;
  last_error: string | null;
}

/** `bots_send_message` from Claude (`mcp__bawthub__…`) or Codex (bare name). */
export function isBotSendName(name: string): boolean {
  return isMcpStyleToolName(name) && normalizeToolName(name) === "bots_send_message";
}

/** Only a real, completed MCP send may anchor a reply to this tool card. */
export function isBotSendCall(call: ToolActivityCall): boolean {
  return isBotSendName(call.name) && call.status === "completed" && call.error !== true;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Read the original structured receipt, even when a waited result has a content
 * field containing the answer (senseToolResult would unwrap that field). */
export function interBotSendReceipt(call: ToolActivityCall): InterBotSendReceipt | null {
  if (!isBotSendCall(call)) return null;
  let raw: unknown = call.result;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { return null; }
  }
  const blocks = Array.isArray(raw) ? raw : asRecord(raw)?.content;
  if (Array.isArray(blocks)) {
    const block = blocks.find((item) => typeof asRecord(item)?.text === "string");
    try { raw = JSON.parse(asRecord(block)?.text as string); } catch { return null; }
  }
  const value = asRecord(raw);
  if (!value) return null;
  const { delivery_id: id, sender_bot_id: sender, target_bot_id: target } = value;
  if (typeof id !== "string" || !/^delivery-[a-f0-9]{32}$/.test(id)
    || typeof sender !== "string" || !sender || typeof target !== "string" || !target
    || value.dispatched === false) return null;
  const replyMode = value.reply_mode === "waited" || value.reply_mode === "async"
    ? value.reply_mode : value.mode === "waited" ? "waited" : "async";
  return { deliveryId: id, senderBotId: sender, targetBotId: target,
    duplicate: value.duplicate === true, replyMode,
    answerReturned: replyMode === "waited" && value.success === true && typeof value.content === "string" };
}

export function interBotSendProgress(call: ToolActivityCall): string | null {
  if (!isBotSendName(call.name)) return null;
  const args = asRecord(call.arguments);
  const target = typeof args?.target_bot_id === "string" && args.target_bot_id.trim()
    ? args.target_bot_id.trim() : "the recipient";
  return args?.wait_for_reply === true || args?.fire_and_forget === false
    ? `Waiting for ${target}'s answer…` : `Sending to ${target}…`;
}

/** A long waited result may have a truncated tool-card preview. Resolve its
 * original full persisted result, not an inferred delivery id from text.
 * `ownerBotId` is the bot whose tool record this is (the chat rendering the
 * card) — the record's read scope. Never the optional `sender_bot_id` tool
 * argument: MCP infers the sender, so most sends omit it. */
export async function resolveInterBotSendReceipt(call: ToolActivityCall, ownerBotId: string,
  userId: string, signal?: AbortSignal): Promise<InterBotSendReceipt | null> {
  const present = interBotSendReceipt(call);
  if (present || !ownerBotId || !isBotSendCall(call) || !call.resultMeta?.recordId
    || !call.resultMeta.available || (call.resultMeta.totalChars ?? 0) <= call.resultMeta.previewChars) return present;
  const full = await fetchCompleteToolResult(call.resultMeta.recordId, ownerBotId, userId, signal);
  return interBotSendReceipt({ ...call, result: full, resultMeta: undefined });
}

/** Only a completed waited tool call actually returned the other bot's answer.
 * Async delivery receipts must not gain a retroactive "Reply from" tool result. */
export function shouldShowInterBotReply(receipt: InterBotSendReceipt): boolean {
  return !receipt.duplicate && receipt.replyMode === "waited" && receipt.answerReturned;
}

export function interBotReplyCaption(
  view: InterBotReplyView | undefined, receipt: InterBotSendReceipt, targetName: string,
): string | null {
  if (view?.reply_status === "pending") return view.status === "QUEUED"
    ? `Queued for ${targetName}.` : receipt.replyMode === "waited"
      ? `Checking ${targetName}'s answer…` : `${targetName} is processing this message.`;
  if (view?.reply_status === "unattributed") return "Delivered into an active turn. No individual reply can be attributed to this message.";
  if (view?.reply_status === "unavailable") return view.status === "CANCELLED"
    ? "Delivery cancelled; no reply." : "Delivery failed; no verified reply.";
  if (view?.reply_status === "unresolved") return "Delivered, but its exact saved answer is unavailable.";
  if (view?.reply_status === "answered" && !view.reply_text) return "No written answer.";
  return null;
}

export function interBotAnswerUrl(receipt: InterBotSendReceipt, userId: string): string {
  const query = new URLSearchParams({ sender_bot_id: receipt.senderBotId, user_id: userId });
  return `/api/chat/proxy/v1/inter-bot-deliveries/${encodeURIComponent(receipt.deliveryId)}/answer?${query}`;
}

export async function fetchInterBotReply(receipt: InterBotSendReceipt, userId: string, signal?: AbortSignal): Promise<InterBotReplyView> {
  const response = await fetch(interBotAnswerUrl(receipt, userId), { cache: "no-store", signal });
  if (!response.ok) throw new Error(`Reply unavailable (${response.status})`);
  const view = await response.json() as InterBotReplyView;
  if (view.delivery_id !== receipt.deliveryId || view.sender_bot_id !== receipt.senderBotId
    || view.target_bot_id !== receipt.targetBotId) throw new Error("Reply identity mismatch");
  return view;
}
