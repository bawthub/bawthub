import type { ApprovalApiRow } from "./approvalHost";
import { isOpenQuestion, type PendingQuestionApiRow } from "./usePendingQuestionsHydration";

const PAGE_SIZE = 200; // Both llm-bawt queue endpoints cap each response at 200.

/** Read the full cross-bot approval queue (the proxy forwards offset). */
export async function fetchPendingApprovals(botIds: readonly string[]): Promise<ApprovalApiRow[]> {
  const wanted = new Set(botIds);
  const rows: ApprovalApiRow[] = [];
  if (!wanted.size) return rows;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const params = new URLSearchParams({ status: "pending", limit: String(PAGE_SIZE), offset: String(offset) });
    const res = await fetch(`/api/chat/approvals?${params}`, { cache: "no-store" });
    if (!res.ok) throw new Error("approval fetch failed");
    const payload = await res.json() as { requests?: ApprovalApiRow[]; total?: number };
    if (!Array.isArray(payload.requests)) throw new Error("invalid approvals response");
    rows.push(...payload.requests.filter((row) => typeof row.id === "string" && row.id.length > 0 &&
      row.status === "pending" && !!row.bot_id && wanted.has(row.bot_id)));
    if (payload.requests.length < PAGE_SIZE ||
      (typeof payload.total === "number" && offset + payload.requests.length >= payload.total)) break;
  }
  return rows;
}

/** Awaiting questions only; resolved history belongs to the chat's per-bot hook. */
export async function fetchPendingQuestions(botIds: readonly string[], userId: string): Promise<PendingQuestionApiRow[]> {
  if (!botIds.length) return [];
  const params = new URLSearchParams({ userId, limit: String(PAGE_SIZE) });
  const res = await fetch(`/api/chat/pending-questions?${params}`, { cache: "no-store" });
  if (!res.ok) throw new Error("question fetch failed");
  const payload = await res.json() as { data?: PendingQuestionApiRow[] };
  if (!Array.isArray(payload.data)) throw new Error("invalid question response");
  let rows = payload.data;
  if (rows.length >= PAGE_SIZE) {
    // The question API has no offset/total. Only fall back to per-bot queries
    // when the global response hits its cap and might have omitted some bots.
    const pages = await Promise.all(botIds.map(async (botId) => {
      const query = new URLSearchParams({ botId, userId, limit: String(PAGE_SIZE) });
      const response = await fetch(`/api/chat/pending-questions?${query}`, { cache: "no-store" });
      if (!response.ok) throw new Error("question fallback failed");
      const page = await response.json() as { data?: PendingQuestionApiRow[] };
      if (!Array.isArray(page.data)) throw new Error("invalid question fallback response");
      return page.data;
    }));
    rows = pages.flat();
  }
  const wanted = new Set(botIds);
  return rows.filter((row) => typeof row.tool_use_id === "string" && row.tool_use_id.length > 0 &&
    isOpenQuestion(row) && row.user_id === userId && wanted.has(row.bot_id));
}
