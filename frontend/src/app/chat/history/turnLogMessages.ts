/**
 * Turn-log → message mapping — expands `/api/chat/turn-logs` records into
 * alternating user/assistant Messages, fetching response-only projections for
 * selected missing turns (with a bounded, user/bot-scoped module cache).
 *
 * Extracted verbatim from ChatUI.tsx (TASK-193 phase 1).
 */
import type { Message, TokenUsage } from "../useChatStore";
import type { ChangedFilesSummary } from "../changedFiles/types";
import { terminalTurnStatus } from "../turnLogs";

export interface TurnLogRecord {
  id?: string;
  created_at?: string;
  ended_at?: string | null;
  user_prompt?: string;
  response_preview?: string;
  status?: string;
  /** TASK-269 lifecycle; "aborted" marks a user Stop (TASK-1267). */
  end_reason?: string | null;
  trigger_message_id?: string;
  /** The trigger user message was hidden (ignored); history omits it on purpose. */
  trigger_hidden?: boolean;
  assistant_message_id?: string;
  /** TASK-661: files this turn changed (same shape as the live turn_complete
   *  event). Grafted onto the assistant bubble on history load. */
  changed_files?: ChangedFilesSummary | null;
  /** Catalog alias of the model that ran this turn — grafted onto the
   *  assistant bubble so the context badge costs it at the right rates. */
  model?: string | null;
  /** Per-turn token accounting persisted by llm-bawt. Keyed off
   *  trigger_message_id so we can graft it onto the assistant bubble that
   *  followed the user message — survives page reloads/history syncs. */
  token_usage?: TokenUsage | null;
}

export interface TurnLogDetailRecord {
  status?: string;
  ended_at?: string | null;
  response?: unknown;
  response_preview?: string;
}

export interface TurnLogScope {
  botId: string;
  userId: string;
}

// Module-scope cache survives Fast Refresh + route navigation, so cap it
// to keep memory bounded under long sessions.  Map preserves insertion
// order, so deleting the first key gives FIFO eviction.
const TURN_LOG_RESPONSE_CACHE_MAX = 200;
const turnLogResponseCache = new Map<string, string>();
function setTurnLogResponseCache(turnId: string, text: string): void {
  // Re-insert on update so the most-recently-written entry is freshest.
  if (turnLogResponseCache.has(turnId)) turnLogResponseCache.delete(turnId);
  turnLogResponseCache.set(turnId, text);
  while (turnLogResponseCache.size > TURN_LOG_RESPONSE_CACHE_MAX) {
    const oldest = turnLogResponseCache.keys().next().value;
    if (oldest === undefined) break;
    turnLogResponseCache.delete(oldest);
  }
}

export function collectTextCandidates(value: unknown, candidates: Set<string>, depth = 0): void {
  if (depth > 6 || value === null || value === undefined) return;

  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return;
    candidates.add(trimmed);
    if ((trimmed.startsWith("{") || trimmed.startsWith("[")) && trimmed.length <= 200_000) {
      try {
        collectTextCandidates(JSON.parse(trimmed), candidates, depth + 1);
      } catch {
        // Ignore non-JSON strings.
      }
    }
    return;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    candidates.add(String(value));
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectTextCandidates(item, candidates, depth + 1);
    }
    return;
  }

  if (typeof value !== "object") return;

  const obj = value as Record<string, unknown>;

  // OpenAI-style completions and responses fields.
  collectTextCandidates(obj.output_text, candidates, depth + 1);
  collectTextCandidates(obj.text, candidates, depth + 1);
  collectTextCandidates(obj.message, candidates, depth + 1);
  collectTextCandidates(obj.content, candidates, depth + 1);
  collectTextCandidates(obj.output, candidates, depth + 1);
  collectTextCandidates(obj.response, candidates, depth + 1);

  if (Array.isArray(obj.choices)) {
    for (const choice of obj.choices) {
      if (!choice || typeof choice !== "object") continue;
      const parsedChoice = choice as Record<string, unknown>;
      collectTextCandidates(parsedChoice.text, candidates, depth + 1);
      collectTextCandidates(parsedChoice.message, candidates, depth + 1);
      collectTextCandidates(parsedChoice.delta, candidates, depth + 1);
      collectTextCandidates(parsedChoice.content, candidates, depth + 1);
    }
  }
}

export function pickBestTextCandidate(candidates: Set<string>): string {
  const unique = Array.from(candidates);
  if (unique.length === 0) return "";

  const isJsonString = (value: string): boolean => {
    const trimmed = value.trim();
    const looksLikeJsonObject = trimmed.startsWith("{") && trimmed.endsWith("}");
    const looksLikeJsonArray = trimmed.startsWith("[") && trimmed.endsWith("]");
    if (!looksLikeJsonObject && !looksLikeJsonArray) return false;
    try {
      JSON.parse(trimmed);
      return true;
    } catch {
      return false;
    }
  };

  const plainText = unique.filter((value) => {
    return !isJsonString(value);
  });

  const pool = plainText.length > 0 ? plainText : unique;
  return pool.sort((a, b) => b.length - a.length)[0] || "";
}

export function extractResponseTextFromTurnDetail(detail: TurnLogDetailRecord): string {
  const candidates = new Set<string>();
  collectTextCandidates(detail.response, candidates);
  const preview = typeof detail.response_preview === "string" ? detail.response_preview.trim() : "";
  if (preview) candidates.add(preview);
  return pickBestTextCandidate(candidates);
}

export async function fetchTurnLogDetailText(turnId: string, scope: TurnLogScope): Promise<string | null> {
  if (!scope.botId.trim() || !scope.userId.trim()) return null;
  const cacheKey = JSON.stringify([scope.userId, scope.botId, turnId]);
  if (turnLogResponseCache.has(cacheKey)) {
    return turnLogResponseCache.get(cacheKey) || null;
  }

  try {
    const params = new URLSearchParams({ bot_id: scope.botId, user_id: scope.userId });
    const response = await fetch(`/api/chat/turn-logs/${encodeURIComponent(turnId)}/response?${params}`, {
      cache: "no-store",
    });
    if (response.ok) {
      const detail = (await response.json()) as TurnLogDetailRecord;
      const text = extractResponseTextFromTurnDetail(detail);
      // Only settled turns are immutable; a running turn's partial text
      // must be re-read on the next call.
      if (terminalTurnStatus(detail)) setTurnLogResponseCache(cacheKey, text);
      return text || null;
    }
  } catch {
    // ignore network errors
  }

  // Failures are transient — do not cache them.
  return null;
}

export async function mapTurnLogsToMessages(turns: TurnLogRecord[], scope: TurnLogScope): Promise<Message[]> {
  const fullResponseByTurnId = new Map<string, string>();
  await Promise.all(
    turns.map(async (turn) => {
      if (!turn.id) return;
      const fullText = await fetchTurnLogDetailText(turn.id, scope);
      if (fullText) {
        fullResponseByTurnId.set(turn.id, fullText);
      }
    })
  );

  const expanded: Message[] = [];
  const chronological = [...turns].reverse();

  for (const turn of chronological) {
    const turnId = turn.id || `turn-${Math.random().toString(16).slice(2)}`;
    const createdAt = turn.created_at;
    const userPrompt = (turn.user_prompt || "").trim();
    const responsePreview = (
      (turn.id ? fullResponseByTurnId.get(turn.id) : "") ||
      turn.response_preview ||
      ""
    ).trim();

    // TASK-1631: the turn's canonical user id when it has one. A server-owned
    // turn (approval continuation, inter-bot delivery) can be read here before
    // its user row reaches /v1/history; a `-user` synthetic would then sit
    // beside the canonical row that turn_start or the next page upserts, and
    // the same prompt renders twice. Only legacy rows keep the turn-id form.
    const userId = turn.trigger_message_id || `${turnId}-user`;
    if (userPrompt) {
      expanded.push({
        id: userId,
        role: "user",
        content: userPrompt,
        timestamp: createdAt,
        animate: false,
      });
    }

    if (responsePreview) {
      const fallbackUserId = userId;
      expanded.push({
        id: turn.assistant_message_id || `${turnId}-assistant`,
        role: "assistant",
        content: responsePreview,
        timestamp: createdAt,
        completedAt: turn.ended_at ?? createdAt,
        replyToMessageId: turn.trigger_message_id || fallbackUserId,
        animate: false,
      });
    }
  }

  return expanded;
}
