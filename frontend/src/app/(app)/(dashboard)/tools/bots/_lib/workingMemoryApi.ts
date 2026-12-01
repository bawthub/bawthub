// Owner REST client for working memory, through the generic llm-bawt proxy
// (/api/chat/proxy/* → llm-bawt /v1/*; docs/WORKING_MEMORY.md 6.2).
// Refusals come back as values, not throws: the UI shows a protected-bot
// refusal and a revision conflict in place, and needs the conflict's item.

import type { WorkingMemoryChanges, WorkingMemoryItem, WorkingMemoryList } from "./workingMemory";

const BASE = "/api/chat/proxy/v1/working-memory";
// The bot-scoped opt-in, written through toolsApi's runtime-settings calls.
// llm-bawt refuses true for protected or non-claude-code bots (400 + detail).
export const WORKING_MEMORY_SETTING = "working_memory_enabled";

export interface WorkingMemoryRefusal {
  status: number;
  code: string;
  message: string;
}

export type WorkingMemoryResult<T> =
  | { ok: true; data: T }
  | { ok: false; refusal: WorkingMemoryRefusal; item?: WorkingMemoryItem };

export interface WorkingMemoryUpdate {
  item: WorkingMemoryItem;
  version: number | null;
  changed: boolean;
}

/**
 * The item a PATCH result puts into the list: only a saved one. A 409's
 * current item stays with the editing card until the user resolves the conflict;
 * applying it at once could move the item to another view and unmount the
 * card holding their draft and the conflict choice.
 */
export function savedItem(result: WorkingMemoryResult<WorkingMemoryUpdate>): WorkingMemoryItem | null {
  return result.ok ? result.data.item : null;
}

export interface WorkingMemoryDeletion {
  item_id: string;
  state: "removed" | "purged";
  version: number | null;
  changed: boolean;
}

function path(...parts: string[]): string {
  return [BASE, ...parts.map((part) => encodeURIComponent(part))].join("/");
}

function refusalMessage(payload: Record<string, unknown>, status: number): string {
  if (typeof payload.message === "string" && payload.message) return payload.message;
  if (typeof payload.detail === "string" && payload.detail) return payload.detail;
  return `Request failed (${status})`;
}

async function call<T>(url: string, init?: RequestInit): Promise<WorkingMemoryResult<T>> {
  let response: Response;
  try {
    response = await fetch(url, {
      cache: "no-store",
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
    });
  } catch (error) {
    return {
      ok: false,
      refusal: { status: 0, code: "network", message: error instanceof Error ? error.message : "Network error" },
    };
  }
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.ok) return { ok: true, data: payload as T };
  const code = typeof payload.error === "string" ? payload.error : "http_error";
  const refusal = { status: response.status, code, message: refusalMessage(payload, response.status) };
  const item = payload.item && typeof payload.item === "object" ? (payload.item as WorkingMemoryItem) : undefined;
  return item ? { ok: false, refusal, item } : { ok: false, refusal };
}

export const workingMemoryApi = {
  list: (botId: string, userId: string) => call<WorkingMemoryList>(path(botId, userId)),

  update: (botId: string, userId: string, itemId: string, expectedRevision: number, changes: WorkingMemoryChanges) =>
    call<WorkingMemoryUpdate>(path(botId, userId, itemId), {
      method: "PATCH",
      body: JSON.stringify({ expected_revision: expectedRevision, ...changes }),
    }),

  remove: (botId: string, userId: string, itemId: string, hard = false) =>
    call<WorkingMemoryDeletion>(`${path(botId, userId, itemId)}${hard ? "?hard=true" : ""}`, { method: "DELETE" }),
};
