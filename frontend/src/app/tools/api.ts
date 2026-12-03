// TASK-557: type declarations moved to ./api-types (re-exported for consumers);
// the client object + helpers stay here.
export * from "./api-types";
import { RequestError } from "@/lib/requestError";
import type {
  ApiErrorShape,
  HistoryResponse,
  SummariesResponse,
  CompanionMoment,
  CompanionMomentStatus,
  CompanionMomentsResponse,
  MemoryStatsResponse,
  MemoryItem,
  MemoryListResponse,
  MemoryMaintenanceResponse,
  SummarizePreviewResponse,
  SummarizeRunResponse,
  StatusResponse,
  ModelsResponse,
  CurrentModelResponse,
  ModelDefinition,
  ModelDefinitionsResponse,
  ModelHarness,
  CatalogModel,
  CatalogModelWrite,
  ModelAccessPath,
  ModelEndpoint,
  ModelEndpointRow,
  JobsResponse,
  JobRunsResponse,
  TurnLogListResponse,
  TurnLogDetailResponse,
  ContextTrendResponse,
  SettingsResponse,
  RuntimeSettingsResponse,
  ConfigSchemaResponse,
  EffectiveConfigResponse,
  ContextSeedResponse,
  ProfileAttributesResponse,
  ProfileDetail,
  ProfilesListResponse,
  BotProfileResponse,
  BotProfileDetail,
  BotProfilePatch,
  BotCreateRequest,
  BotTag,
  BotTagCatalogResponse,
  BotTagCreate,
  BotTagPatch,
  BotTagUse,
  Persona,
  PromptScopeType,
  PromptRecord,
  PromptIndexResponse,
  PromptListResponse,
  PromptTemplateValidateResponse,
  PromptVersionsResponse,
  PromptSeedDefaultsResponse,
} from "./api-types";

export interface OrphanOutcome {
  child: string;
  status: "committed" | "halted" | "unknown";
  row_count?: number;
  error?: string;
  journal_error?: string;
}

export interface OrphanCleanupResult {
  dry_run: boolean;
  manifest: {
    sha256: string;
    counts: { proposed: number; held: number; nonempty: number };
    content: {
      children: Array<{
        child: string;
        storage_id: string;
        row_count: number | null;
        disposition: "held" | "proposed";
        action: string | null;
      }>;
    };
  };
  status?: "completed";
  outcomes?: OrphanOutcome[];
  committed_count?: number;
  journal?: string | null;
  journal_incomplete?: boolean;
  journal_error?: string | null;
}

export interface OrphanHaltReceipt {
  dry_run: false;
  status: "completed" | "partial" | "halted" | "unknown";
  outcomes: OrphanOutcome[];
  committed_count: number;
  journal: string;
  journal_incomplete: boolean;
  journal_error: string | null;
  failed_child?: string;
  error?: string | null;
  warning?: string;
}

/** Never enable cleanup against the legacy, digestless API response. */
export function parseOrphanPreview(value: unknown): OrphanCleanupResult {
  const v = value as Partial<OrphanCleanupResult> | null;
  const manifest = v?.manifest;
  const counts = manifest?.counts;
  const children = manifest?.content?.children;
  if (v?.dry_run !== true || !manifest || !/^[a-f0-9]{64}$/.test(manifest.sha256 ?? "") ||
      !counts || ![counts.proposed, counts.held, counts.nonempty].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      !Array.isArray(children) || children.some((child) => !child || typeof child.child !== "string" ||
        typeof child.storage_id !== "string" || !["held", "proposed"].includes(child.disposition) ||
        (child.row_count !== null && !Number.isSafeInteger(child.row_count)))) {
    throw new Error("Cleanup unavailable: backend does not provide a digest-bound partition manifest. Execution disabled.");
  }
  return v as OrphanCleanupResult;
}

export function parseOrphanExecution(value: unknown): OrphanCleanupResult | OrphanHaltReceipt {
  const invalid = () => { throw new Error("Cleanup outcome is unknown: inspect the server journal before retrying."); };
  if (!value || typeof value !== "object") return invalid();
  const v = value as Partial<OrphanHaltReceipt> & { manifest?: OrphanCleanupResult["manifest"] };
  if (v.dry_run !== false || !["completed", "partial", "halted", "unknown"].includes(v.status ?? "") ||
      !Array.isArray(v.outcomes) || !Number.isSafeInteger(v.committed_count) ||
      typeof v.journal_incomplete !== "boolean" ||
      !(typeof v.journal === "string" || (v.journal === null && v.outcomes.length === 0)) ||
      (v.journal_incomplete ? typeof v.journal_error !== "string" || !v.journal_error : v.journal_error != null)) {
    return invalid();
  }
  const outcomes = v.outcomes as OrphanOutcome[];
  if (outcomes.some((item) => !item || typeof item.child !== "string" ||
        !["committed", "halted", "unknown"].includes(item.status) ||
        (item.journal_error != null && typeof item.journal_error !== "string")) ||
      new Set(outcomes.map((item) => item.child)).size !== outcomes.length ||
      outcomes.filter((item) => item.status === "committed").length !== v.committed_count) return invalid();
  const unresolved = outcomes.filter((item) => item.status !== "committed");
  if (v.status === "completed" && (unresolved.length || v.failed_child !== undefined)) return invalid();
  if (v.status === "unknown" && !unresolved.some((item) => item.status === "unknown")) return invalid();
  if (v.status === "partial" && (!v.committed_count || unresolved.some((item) => item.status === "unknown"))) return invalid();
  if (v.status === "halted" && (v.committed_count !== 0 || !unresolved.length)) return invalid();
  if (unresolved.length && v.failed_child !== unresolved[unresolved.length - 1].child) return invalid();
  if (!unresolved.length && v.failed_child !== undefined) return invalid();
  if (v.manifest) {
    parseOrphanPreview({ ...v, dry_run: true });
    if (v.status !== "completed" || v.journal_incomplete ||
        v.committed_count !== v.manifest.counts.proposed) return invalid();
    return v as OrphanCleanupResult;
  }
  return v as OrphanHaltReceipt;
}

export function isOrphanHaltReceipt(value: OrphanCleanupResult | OrphanHaltReceipt): value is OrphanHaltReceipt {
  return !("manifest" in value);
}

export function formatOrphanExecutionNotice(result: OrphanCleanupResult | OrphanHaltReceipt): {
  tone: "success" | "error"; message: string;
} {
  const count = result.committed_count ?? result.outcomes?.length ?? 0;
  if (result.journal_incomplete) {
    return { tone: "error", message: `Cleanup ${result.status}: ${count} partitions committed. Journal incomplete: ${result.journal_error}. Journal: ${result.journal}. Reconcile before retrying.` };
  }
  if (result.status === "completed") {
    return { tone: "success", message: `Dropped ${count} orphan partitions.` };
  }
  const halt = result as OrphanHaltReceipt;
  const stopped = halt.failed_child ? ` Failed at ${halt.failed_child}.` : " Remaining children were not executed.";
  return { tone: "error", message: `Cleanup ${halt.status}: ${count} partitions committed.${stopped} Journal: ${halt.journal}. Inspect before retrying.` };
}

export function formatApiError(payload: ApiErrorShape, status: number): string {
  const raw = payload?.detail ?? payload?.error ?? payload?.message;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    const messages = raw.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const issue = item as { loc?: unknown; msg?: unknown };
      if (typeof issue.msg !== "string") return [];
      const field = Array.isArray(issue.loc)
        ? issue.loc.filter((part) => part !== "body").join(" → ")
        : "";
      return [field ? `${field}: ${issue.msg}` : issue.msg];
    });
    if (messages.length) return messages.join("; ");
  }
  // A typed detail object ({code, message, ...}) carries its own readable message.
  if (raw && typeof raw === "object" && typeof (raw as { message?: unknown }).message === "string") {
    return (raw as { message: string }).message;
  }
  return raw ? JSON.stringify(raw) : `Request failed (${status})`;
}

/** The shared JSON fetch for llm-bawt proxy calls; failures throw {@link ApiError}. */
export async function requestJson<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, {
    cache: "no-store",
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
  });

  const payload = (await response.json().catch(() => ({}))) as T & ApiErrorShape;

  if (!response.ok) {
    // 5xx surfacing is handled centrally by installGlobalFetchNotifier (it wraps
    // window.fetch), so no notify() here — this just throws for the caller.
    throw new ApiError(formatApiError(payload, response.status), response.status, payload?.detail);
  }

  return payload;
}

/** A failed request; `status` and the raw `detail` let callers branch on typed errors. */
export class ApiError extends RequestError {
  constructor(message: string, status: number, readonly detail: unknown) {
    super(message, status);
    this.name = "ApiError";
  }
}

/** A query string from params, skipping empty values. */
export function q(params: Record<string, string | number | boolean | null | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  return search.toString();
}

const TIME_SORT_KEYS = [
  "timestamp",
  "created_at",
  "updated_at",
  "started_at",
  "finished_at",
  "last_run_at",
  "next_run_at",
  "session_start_time",
  "session_end_time",
] as const;

const ISO_WITHOUT_TIMEZONE_RE = /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?$/;

function normalizeTimestampString(value: string): string {
  const trimmed = value.trim();
  if (ISO_WITHOUT_TIMEZONE_RE.test(trimmed)) {
    return `${trimmed.replace(" ", "T")}Z`;
  }
  return trimmed;
}

function toEpochMs(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return value > 1e12 ? value : value * 1000;
  }

  if (typeof value === "string") {
    const trimmed = normalizeTimestampString(value);
    if (!trimmed) return null;

    const numeric = Number(trimmed);
    if (Number.isFinite(numeric)) {
      return numeric > 1e12 ? numeric : numeric * 1000;
    }

    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : parsed;
  }

  return null;
}

function getTimeSortValue(item: unknown): number {
  if (!item || typeof item !== "object") {
    return Number.NEGATIVE_INFINITY;
  }

  const record = item as Record<string, unknown>;
  for (const key of TIME_SORT_KEYS) {
    const ts = toEpochMs(record[key]);
    if (ts !== null) return ts;
  }
  return Number.NEGATIVE_INFINITY;
}

function sortByMostRecent<T>(items: T[]): T[] {
  if (items.length < 2) return items;
  return [...items].sort((a, b) => getTimeSortValue(b) - getTimeSortValue(a));
}

export const toolsApi = {
  getStatus: () => requestJson<StatusResponse>("/api/chat/proxy/status"),
  getHealth: () => requestJson<StatusResponse>("/api/chat/proxy/health"),
  getModels: () => requestJson<ModelsResponse>("/api/chat/proxy/v1/models"),
  getCurrentModel: () => requestJson<CurrentModelResponse>("/api/chat/proxy/v1/models/current"),

  getHistory: async (botId: string, limit = 10) => {
    const data = await requestJson<HistoryResponse>(`/api/chat/proxy/v1/history?${q({ bot_id: botId, limit })}`);
    return {
      ...data,
      messages: sortByMostRecent(data.messages || []),
    };
  },
  deleteHistoryMessage: (messageId: string, botId: string) =>
    requestJson<unknown>(`/api/chat/history/${encodeURIComponent(messageId)}?${q({ bot_id: botId })}`, {
      method: "DELETE",
    }),
  getSummaries: async (botId: string, limit = 10) => {
    const data = await requestJson<SummariesResponse>(`/api/chat/proxy/v1/history/summaries?${q({ bot_id: botId, limit })}`);
    return {
      ...data,
      summaries: sortByMostRecent(data.summaries || []),
    };
  },
  updateSummary: (summaryId: string, botId: string, content: string) =>
    requestJson<unknown>(`/api/chat/proxy/v1/history/summary/${encodeURIComponent(summaryId)}?${q({ bot_id: botId })}`, {
      method: "PATCH",
      body: JSON.stringify({ content }),
    }),
  deleteSummary: (summaryId: string, botId: string) =>
    requestJson<unknown>(`/api/chat/proxy/v1/history/summary/${encodeURIComponent(summaryId)}?${q({ bot_id: botId })}`, {
      method: "DELETE",
    }),

  // TASK-2725: a companion bot's remembered moments (operator-only upstream).
  getCompanionMoments: (botId: string) =>
    requestJson<CompanionMomentsResponse>(`/api/chat/proxy/v1/memory/companion/moments?${q({ bot_id: botId })}`),
  updateCompanionMoment: (botId: string, id: string, patch: { what?: string; status?: CompanionMomentStatus }) =>
    requestJson<CompanionMoment>(`/api/chat/proxy/v1/memory/companion/moments/${encodeURIComponent(id)}?${q({ bot_id: botId })}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  forgetCompanionMoment: (botId: string, id: string) =>
    requestJson<{ success: boolean; id: string }>(`/api/chat/proxy/v1/memory/companion/moments/${encodeURIComponent(id)}?${q({ bot_id: botId })}`, {
      method: "DELETE",
    }),

  getMemoryStats: (botId: string) =>
    requestJson<MemoryStatsResponse>(`/api/chat/proxy/v1/memory/stats?${q({ bot_id: botId })}`),
  getMemoryList: async (botId: string, limit = 10) => {
    const data = await requestJson<MemoryListResponse>(`/api/chat/proxy/v1/memory?${q({ bot_id: botId, limit })}`);
    return {
      ...data,
      results: sortByMostRecent(data.results || []),
    };
  },
  searchMemory: (botId: string, query: string, limit = 10) =>
    requestJson<MemoryListResponse>(`/api/chat/proxy/v1/memory/search?${q({ bot_id: botId })}`, {
      method: "POST",
      body: JSON.stringify({ query, limit }),
    }),
  updateMemory: (
    memoryId: string,
    botId: string,
    payload: { content?: string | null; importance?: number | null; tags?: string[] | null }
  ) =>
    requestJson<MemoryItem>(`/api/chat/proxy/v1/memory/${encodeURIComponent(memoryId)}?${q({ bot_id: botId })}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteMemory: (memoryId: string, botId: string) =>
    requestJson<unknown>(`/api/chat/proxy/v1/memory/${encodeURIComponent(memoryId)}?${q({ bot_id: botId })}`, {
      method: "DELETE",
    }),
  consolidateMemory: (
    botId: string,
    payload?: { dry_run?: boolean; similarity_threshold?: number | null }
  ) =>
    requestJson<MemoryMaintenanceResponse>(`/api/chat/memory/consolidate?${q({ bot_id: botId })}`, {
      method: "POST",
      body: JSON.stringify(payload || {}),
    }),
  regenerateMemoryEmbeddings: (botId: string) =>
    requestJson<MemoryMaintenanceResponse>(`/api/chat/memory/regenerate-embeddings?${q({ bot_id: botId })}`, {
      method: "POST",
    }),
  getSummarizePreview: (botId: string) =>
    requestJson<SummarizePreviewResponse>(`/api/chat/proxy/v1/history/summarize/preview?${q({ bot_id: botId })}`),
  runSummarize: (
    botId: string,
    payload?: { use_heuristic?: boolean; model?: string | null }
  ) =>
    requestJson<SummarizeRunResponse>(`/api/chat/proxy/v1/history/summarize?${q({ bot_id: botId })}`, {
      method: "POST",
      body: JSON.stringify(payload || {}),
    }),
  rebuildSummaries: (
    botId: string,
    payload: {
      sessions?: number;
      start_ts?: string | null;
      end_ts?: string | null;
      purge_existing?: boolean;
      use_heuristic?: boolean;
      model?: string | null;
    }
  ) =>
    requestJson<SummarizeRunResponse>(
      `/api/chat/proxy/v1/history/summarize/rebuild?${q({
        bot_id: botId,
        ...payload,
      })}`,
      { method: "POST" }
    ),

  getJobs: async (botId: string, limit = 20) => {
    const data = await requestJson<JobsResponse>(`/api/chat/proxy/v1/jobs?${q({ bot_id: botId, limit })}`);
    return {
      ...data,
      jobs: sortByMostRecent(data.jobs || []),
    };
  },
  getJobRuns: async (botId: string, limit = 20) => {
    const data = await requestJson<JobRunsResponse>(`/api/chat/proxy/v1/jobs/runs?${q({ bot_id: botId, limit })}`);
    return {
      ...data,
      runs: sortByMostRecent(data.runs || []),
    };
  },
  getTasks: async (botId: string, limit = 20) => {
    const data = await requestJson<{ tasks: unknown[]; total_count: number }>(`/api/chat/proxy/v1/tasks?${q({ bot_id: botId, limit })}`);
    const sortedTasks = Array.isArray(data.tasks) ? sortByMostRecent(data.tasks) : [];
    return {
      ...data,
      tasks: sortedTasks,
    };
  },

  getBotProfiles: (limit = 50, offset = 0) =>
    requestJson<BotProfileResponse>(`/api/chat/proxy/v1/bots/profiles?${q({ limit, offset })}`),
  /** Every bot profile, paged at the server's 1000-row maximum. */
  getAllBotProfiles: async (): Promise<BotProfileResponse> => {
    const pageSize = 1000;
    const profiles: BotProfileResponse["profiles"] = [];
    for (let offset = 0; ; offset += pageSize) {
      const page = await toolsApi.getBotProfiles(pageSize, offset);
      profiles.push(...page.profiles);
      if (page.profiles.length < pageSize) return { ...page, profiles };
    }
  },
  getBotProfile: (slug: string) =>
    requestJson<BotProfileDetail>(`/api/chat/proxy/v1/bots/${encodeURIComponent(slug)}/profile`),
  /** One transaction for the complete profile, tags and explicit runtime overrides. */
  createBot: (payload: BotCreateRequest) =>
    requestJson<BotProfileDetail>("/api/chat/proxy/v1/bots", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  /** Partial update — preserves normalized routing and bridge-managed profile state. */
  patchBotProfile: (slug: string, payload: BotProfilePatch) =>
    requestJson<BotProfileDetail>(`/api/chat/proxy/v1/bots/${encodeURIComponent(slug)}/profile`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  // ── Bot tag catalog (TASK-1329, BOT_TAGS.md §8). Assignments go through
  // patchBotProfile({ tags }); only a profile-less bot's are removed here. ──
  listBotTags: async () =>
    (await requestJson<BotTagCatalogResponse>(`/api/chat/proxy/v1/bot-tags`)).data,
  createBotTag: (payload: BotTagCreate) =>
    requestJson<BotTag>(`/api/chat/proxy/v1/bot-tags`, { method: "POST", body: JSON.stringify(payload) }),
  updateBotTag: (slug: string, payload: BotTagPatch) =>
    requestJson<BotTag>(`/api/chat/proxy/v1/bot-tags/${encodeURIComponent(slug)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteBotTag: (slug: string) =>
    requestJson<{ deleted: string }>(`/api/chat/proxy/v1/bot-tags/${encodeURIComponent(slug)}`, { method: "DELETE" }),
  // Tag instructions are a versioned global registry prompt (TASK-1249). The
  // first save allocates the tag's prompt_key; clearing detaches it and keeps history.
  saveBotTagInstructions: (slug: string, body: string, updatedBy?: string) =>
    requestJson<BotTag>(`/api/chat/proxy/v1/bot-tags/${encodeURIComponent(slug)}/instructions`, {
      method: "PUT",
      body: JSON.stringify({ body, ...(updatedBy ? { updated_by: updatedBy } : {}) }),
    }),
  clearBotTagInstructions: (slug: string) =>
    requestJson<BotTag>(`/api/chat/proxy/v1/bot-tags/${encodeURIComponent(slug)}/instructions`, { method: "DELETE" }),
  removeBotTagAssignment: (slug: string, bot: string) =>
    requestJson<BotTagUse & { tag: string }>(
      `/api/chat/proxy/v1/bot-tags/${encodeURIComponent(slug)}/assignments/${encodeURIComponent(bot)}`,
      { method: "DELETE" },
    ),

  // ── Personas (switchable system-prompt overrides, TASK-477) ──────────
  listPersonas: () =>
    requestJson<{ personas: Persona[] }>(`/api/chat/proxy/v1/personas`),
  getPersona: (id: number) =>
    requestJson<Persona>(`/api/chat/proxy/v1/personas/${id}`),
  createPersona: (payload: { title: string; body: string }) =>
    requestJson<Persona>(`/api/chat/proxy/v1/personas`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updatePersona: (id: number, payload: { title?: string; body?: string }) =>
    requestJson<Persona>(`/api/chat/proxy/v1/personas/${id}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deletePersona: (id: number) =>
    requestJson<{ deleted: boolean; id: number }>(`/api/chat/proxy/v1/personas/${id}`, {
      method: "DELETE",
    }),

  cleanupOrphans: (dryRun = true, manifestDigest?: string) =>
    requestJson<unknown>(
      `/api/chat/proxy/v1/bots/cleanup-orphans?dry_run=${dryRun}` +
        (manifestDigest ? `&manifest_digest=${encodeURIComponent(manifestDigest)}` : ""),
      { method: "POST" }
    ),

  deleteBotProfile: async (slug: string): Promise<void> => {
    const response = await fetch(`/api/chat/proxy/v1/bots/${encodeURIComponent(slug)}/profile`, {
      method: "DELETE",
      cache: "no-store",
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(text || `Delete failed (${response.status})`);
    }
  },

  listPrompts: (params?: {
    category?: string;
    scopeType?: PromptScopeType;
    scopeId?: string;
    includeDefaults?: boolean;
  }) =>
    requestJson<PromptListResponse>(
      `/api/chat/proxy/v1/prompts?${q({
        category: params?.category,
        scope_type: params?.scopeType ?? "global",
        scope_id: params?.scopeId,
        include_defaults: params?.includeDefaults ?? true,
      })}`
    ),
  listPromptIndex: (params?: {
    scopeType?: PromptScopeType;
    scopeId?: string;
    includeDefaults?: boolean;
  }) =>
    requestJson<PromptIndexResponse>(
      `/api/chat/proxy/v1/prompts/index?${q({
        scope_type: params?.scopeType ?? "global",
        scope_id: params?.scopeId,
        include_defaults: params?.includeDefaults ?? true,
      })}`
    ),
  getPromptOverrides: (key: string) =>
    requestJson<PromptIndexResponse>(
      `/api/chat/proxy/v1/prompts/${encodeURIComponent(key)}/overrides`
    ),
  getPrompt: (
    key: string,
    params?: {
      scopeType?: PromptScopeType;
      scopeId?: string;
      exact?: boolean;
    }
  ) =>
    requestJson<PromptRecord>(
      `/api/chat/proxy/v1/prompts/${encodeURIComponent(key)}?${q({
        scope_type: params?.scopeType ?? "global",
        scope_id: params?.scopeId,
        exact: params?.exact ?? false,
      })}`
    ),
  savePrompt: (
    key: string,
    payload: {
      body: string;
      title: string;
      category?: string | null;
      format?: string | null;
      scope_type: PromptScopeType;
      scope_id?: string | null;
      required_vars?: string[];
      metadata?: Record<string, unknown> | null;
      updated_by?: string;
      change_note?: string;
    },
    method: "PUT" | "PATCH" = "PATCH"
  ) => {
    // Strip null/undefined values — backend rejects null for dict fields like metadata
    const cleaned = Object.fromEntries(
      Object.entries(payload).filter(([, v]) => v != null)
    );
    return requestJson<PromptRecord>(`/api/chat/proxy/v1/prompts/${encodeURIComponent(key)}`, {
      method,
      body: JSON.stringify(cleaned),
    });
  },
  setPromptSyncClass: (
    key: string,
    sync: "product" | "install" | null,
    params?: { scopeType?: PromptScopeType; scopeId?: string },
  ) => requestJson<{ key: string; sync: "product" | "install"; explicit: "product" | "install" | null }>(
    `/api/chat/proxy/v1/prompts/${encodeURIComponent(key)}/sync-class`,
    {
      method: "PUT",
      body: JSON.stringify({ sync, scope_type: params?.scopeType ?? "global", scope_id: params?.scopeId }),
    },
  ),
  validatePrompt: (
    key: string,
    payload?: {
      body?: string;
      required_vars?: string[];
      variables?: Record<string, string>;
    }
  ) =>
    requestJson<PromptTemplateValidateResponse>(
      `/api/chat/proxy/v1/prompts/${encodeURIComponent(key)}/validate`,
      {
        method: "POST",
        body: JSON.stringify(payload || {}),
      }
    ),
  previewPrompt: (
    key: string,
    payload?: {
      body?: string;
      required_vars?: string[];
      variables?: Record<string, string>;
    },
    params?: {
      scopeType?: PromptScopeType;
      scopeId?: string;
    }
  ) =>
    requestJson<PromptTemplateValidateResponse>(
      `/api/chat/proxy/v1/prompts/${encodeURIComponent(key)}/preview?${q({
        scope_type: params?.scopeType ?? "global",
        scope_id: params?.scopeId,
      })}`,
      {
        method: "POST",
        body: JSON.stringify(payload || {}),
      }
    ),
  resetPrompt: (
    key: string,
    params?: {
      scopeType?: PromptScopeType;
      scopeId?: string;
    }
  ) =>
    requestJson<PromptRecord>(
      `/api/chat/proxy/v1/prompts/${encodeURIComponent(key)}/reset?${q({
        scope_type: params?.scopeType ?? "global",
        scope_id: params?.scopeId,
      })}`,
      {
        method: "POST",
      }
    ),
  getPromptVersions: (
    key: string,
    params?: {
      scopeType?: PromptScopeType;
      scopeId?: string;
    }
  ) =>
    requestJson<PromptVersionsResponse>(
      `/api/chat/proxy/v1/prompts/${encodeURIComponent(key)}/versions?${q({
        scope_type: params?.scopeType ?? "global",
        scope_id: params?.scopeId,
      })}`
    ),
  seedPromptDefaults: () =>
    requestJson<PromptSeedDefaultsResponse>(`/api/chat/proxy/v1/prompts/seed-defaults`, {
      method: "POST",
    }),

  getSettings: async (botId: string, limit = 30) => {
    const data = await requestJson<SettingsResponse>(
      `/api/chat/proxy/v1/settings/all?${q({ scope_type: "bot", scope_id: botId, limit })}`
    );
    return {
      ...data,
      settings: sortByMostRecent(data.settings || []),
    };
  },
  getRuntimeSettings: (scopeType: "global" | "bot", scopeId?: string) =>
    requestJson<RuntimeSettingsResponse>(
      `/api/chat/proxy/v1/settings?${q({ scope_type: scopeType, scope_id: scopeId })}`
    ),
  setRuntimeSetting: (scopeType: "global" | "bot", key: string, value: unknown, scopeId?: string) =>
    requestJson<unknown>(`/api/chat/proxy/v1/settings`, {
      method: "PUT",
      body: JSON.stringify({ scope_type: scopeType, scope_id: scopeId, key, value }),
    }),
  deleteRuntimeSetting: (scopeType: "global" | "bot", key: string, scopeId?: string) =>
    requestJson<unknown>(`/api/chat/proxy/v1/settings?${q({ scope_type: scopeType, scope_id: scopeId, key })}`, {
      method: "DELETE",
    }),

  // Typed setting registry (TASK-491/507) — drives dynamic, bot_type-aware
  // rendering so the admin UI never shows a control the backend ignores.
  getConfigSchema: (botType?: "chat" | "agent") =>
    requestJson<ConfigSchemaResponse>(
      `/api/chat/proxy/v1/config/schema${botType ? `?${q({ bot_type: botType })}` : ""}`
    ),
  // Effective-config inspector (TASK-487/507) — the resolved prompt sections +
  // settings with per-source provenance for a given (bot, user).
  getEffectiveConfig: (bot: string, user?: string, prompt?: string) =>
    requestJson<EffectiveConfigResponse>(
      `/api/chat/proxy/v1/config/effective?${q({ bot, user, prompt })}`
    ),
  // Context-seed preview (TASK-620) — the EXACT payload a `/new` assembles for
  // this bot (same build_context_seed the live dispatch uses), read-only, plus
  // the Tier-2 budget decomposition and the sizing knobs with provenance.
  getContextSeed: (botId: string, model?: string) =>
    requestJson<ContextSeedResponse>(
      `/api/chat/proxy/v1/history/context-seed?${q({ bot_id: botId, model })}`
    ),

  getTurnLogs: async (botId: string, limit = 20) => {
    const data = await requestJson<TurnLogListResponse>(`/api/chat/proxy/v1/turn-logs?${q({ bot_id: botId, limit })}`);
    return {
      ...data,
      turns: sortByMostRecent(data.turns || []),
    };
  },
  getContextTrend: (botId: string, userId: string, signal?: AbortSignal) =>
    requestJson<ContextTrendResponse>(
      `/api/chat/proxy/v1/turn-logs/context-trend?${q({ bot_id: botId, user_id: userId })}`,
      { signal },
    ),
  getTurnLogDetail: (turnId: string) =>
    requestJson<TurnLogDetailResponse>(`/api/chat/proxy/v1/turn-logs/${encodeURIComponent(turnId)}`),

  getProfileAttributes: (limit = 20) =>
    requestJson<ProfileAttributesResponse>(
      `/api/chat/proxy/v1/profiles/attribute?${q({ entity_type: "user", limit })}`
    ),
  getProfileAttributesByEntity: (
    entityType: "user" | "bot",
    entityId: string,
    limit = 200
  ) =>
    requestJson<ProfileAttributesResponse>(
      `/api/chat/proxy/v1/profiles/attribute?${q({ entity_type: entityType, entity_id: entityId, limit })}`
    ),
  getProfiles: (entityType?: "user" | "bot") =>
    requestJson<ProfilesListResponse>(`/api/chat/proxy/v1/profiles${entityType ? `?${q({ entity_type: entityType })}` : ""}`),
  getProfileByEntity: (entityType: "user" | "bot", entityId: string) =>
    requestJson<ProfileDetail>(`/api/chat/proxy/v1/profiles/${entityType}/${encodeURIComponent(entityId)}`),
  updateProfile: (
    entityType: "user" | "bot",
    entityId: string,
    payload: {
      display_name?: string;
      description?: string;
      summary?: string;
      email?: string;
      color?: string;
      avatar?: string;
    }
  ) =>
    requestJson<ProfileDetail>(`/api/chat/proxy/v1/profiles/${entityType}/${encodeURIComponent(entityId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  rebuildProfile: (entityType: "user" | "bot", entityId: string) =>
    requestJson<{ task_id: string }>("/api/chat/proxy/v1/tasks", {
      method: "POST",
      body: JSON.stringify({
        task_type: "profile_maintenance",
        user_id: entityId,
        payload: { entity_type: entityType, entity_id: entityId },
      }),
    }),
  getProfileRebuildStatus: (taskId: string) =>
    requestJson<{ status: string; error?: string | null; result?: { error?: string | null; attributes_before?: number } | null }>(
      `/api/chat/proxy/v1/tasks/${encodeURIComponent(taskId)}`,
    ),
  upsertProfileAttribute: (payload: {
    entity_type: "user" | "bot";
    entity_id: string;
    category: string;
    key: string;
    value: unknown;
    confidence?: number;
    source?: string;
  }) =>
    requestJson<ProfileAttributesResponse["attributes"][number]>(`/api/chat/proxy/v1/profiles/attribute`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateProfileAttribute: (
    attributeId: number,
    payload: { value?: unknown; confidence?: number | null; source?: string | null }
  ) =>
    requestJson<ProfileAttributesResponse["attributes"][number]>(
      `/api/chat/proxy/v1/profiles/attribute/${attributeId}`,
      {
        method: "PATCH",
        body: JSON.stringify(payload),
      }
    ),
  deleteProfileAttribute: (attributeId: number) =>
    requestJson<unknown>(`/api/chat/proxy/v1/profiles/attribute/${attributeId}`, {
      method: "DELETE",
    }),

  // Normalized model catalog CRUD + cascade
  getModelHarnesses: () =>
    requestJson<{ harnesses: ModelHarness[] }>("/api/chat/proxy/v1/models/catalog/harnesses"),
  getCatalogModels: (accessPath?: string) =>
    requestJson<{ models: CatalogModel[] }>(
      `/api/chat/proxy/v1/models/catalog/models${accessPath ? `?${q({ access_path: accessPath })}` : ""}`
    ),
  putCatalogModel: (key: string, payload: CatalogModelWrite) =>
    requestJson<CatalogModel>(`/api/chat/proxy/v1/models/catalog/models/${encodeURIComponent(key)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteCatalogModel: (key: string) =>
    requestJson<{ ok: boolean }>(`/api/chat/proxy/v1/models/catalog/models/${encodeURIComponent(key)}`, {
      method: "DELETE",
    }),
  /** `agentBackend` filters to paths any harness of that bridge can run (e.g. claude-code covers claude-proxy too). */
  getModelAccessPaths: (harness?: string, agentBackend?: string) =>
    requestJson<{ access_paths: ModelAccessPath[] }>(
      `/api/chat/proxy/v1/models/catalog/access-paths${
        harness || agentBackend ? `?${q({ harness, agent_backend: agentBackend })}` : ""
      }`
    ),
  putModelAccessPath: (
    key: string,
    payload: Omit<ModelAccessPath, "id" | "key" | "connection" | "created_at" | "updated_at">,
  ) =>
    requestJson<ModelAccessPath>(`/api/chat/proxy/v1/models/catalog/access-paths/${encodeURIComponent(key)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  deleteModelAccessPath: (key: string) =>
    requestJson<{ ok: boolean }>(`/api/chat/proxy/v1/models/catalog/access-paths/${encodeURIComponent(key)}`, {
      method: "DELETE",
    }),
  /**
   * `agentBackend` (claude-code | codex) lists every route that bridge can run
   * and stamps each row with the harness the bot would save with; it cannot be
   * combined with `harness`.
   */
  getModelEndpoints: (
    filters: { harness?: string; agentBackend?: string; accessPath?: string; model?: string } = {},
  ) =>
    requestJson<{ endpoints: ModelEndpoint[] }>(
      `/api/chat/proxy/v1/models/catalog/endpoints?${q({
        harness: filters.harness,
        agent_backend: filters.agentBackend,
        access_path: filters.accessPath,
        model: filters.model,
      })}`
    ),
  putModelEndpoint: (
    modelKey: string,
    accessKey: string,
    payload: Partial<Pick<ModelEndpoint, "upstream_model_id" | "serving_config" | "context_window_override" | "tool_support_override" | "pricing" | "legacy_type">> & { endpoint_id?: number }
  ) =>
    requestJson<ModelEndpointRow>(
      `/api/chat/proxy/v1/models/catalog/endpoints/${encodeURIComponent(modelKey)}/${encodeURIComponent(accessKey)}`,
      { method: "PUT", body: JSON.stringify(payload) }
    ),
  deleteModelEndpoint: (id: number) =>
    requestJson<{ ok: boolean }>(`/api/chat/proxy/v1/models/catalog/endpoints/${id}`, {
      method: "DELETE",
    }),

  // Guarded legacy reads retained during cutover.
  getModelDefinitions: () =>
    requestJson<ModelDefinitionsResponse>("/api/chat/proxy/v1/models/definitions"),
  getModelDefinition: (alias: string) =>
    requestJson<ModelDefinition>(`/api/chat/proxy/v1/models/definitions/${encodeURIComponent(alias)}`),
};
