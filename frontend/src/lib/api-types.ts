// Shared tools API types, split out of api.ts (TASK-557). Re-exported from
// api.ts so `import { X } from "../api"` (20+ consumers) is unchanged.

export interface SummaryItem {
  id: string;
  content: string;
  timestamp: number;
  session_start_time?: string;
  session_end_time?: string;
  message_count?: number;
  method?: string;
}

/** A 200 with `success: false` is a refusal, not a deletion. */
export type DeleteSummaryResponse = { success?: boolean; messages_restored?: number; detail?: string | null };

export interface SummariesResponse {
  bot_id: string;
  summaries: SummaryItem[];
  total_count: number;
}

/** Something a chat bot remembers about the user (llm-bawt /v1/memory/companion/moments). */
export type CompanionMomentStatus = "active" | "muted" | "retired";
export type CompanionMomentKind = "life" | "promise" | "style" | "joke" | "milestone";

/** A wording that was replaced, and when and by whom. */
export interface CompanionMomentVersion {
  what: string;
  until: string;
  by: "bot" | "user";
  /** When the user first said it, if this wording had its own date. */
  told_at?: string | null;
}

export interface CompanionMoment {
  id: string;
  user_id: string;
  what: string;
  kind: CompanionMomentKind | null;
  told_at: string;
  significance: number;
  /** A plain date: when the bot may bring it up. */
  follow_up_after: string | null;
  status: CompanionMomentStatus;
  user_edited: boolean;
  /** Oldest first. */
  old_versions: CompanionMomentVersion[];
  source_count: number;
  retired_by: "bot" | "user" | null;
  retired_why: string | null;
  retired_at: string | null;
}

export interface CompanionMemoryUpdate {
  id: string;
  /** The night it belongs to, a plain date. */
  day: string;
  status: "done" | "waiting" | "refused" | "claimed";
  at: string;
  added: string[];
  revised: string[];
  retired: string[];
  /** Updates from one run share it. */
  run_id: string | null;
  messages_read: number;
  /** The user turned its changes down. */
  discarded: boolean;
}

/** What a refused update would have done; nothing is changed until the user applies it. */
export interface CompanionHeldUpdate {
  touched: number;
  of: number;
  revise: { id: string; before: string; what: string }[];
  drop: { id: string; before: string; why: string }[];
  add: { what: string }[];
}

export interface CompanionMemoryProblem {
  update_id: string;
  kind: "refused" | "failed";
  detail: string;
  since: string;
  /** When it will be tried again. */
  retry_at: string | null;
  tried_at: string | null;
  nights: number;
  held: CompanionHeldUpdate | null;
}

export interface CompanionMemoryStatus {
  on: boolean;
  can_update: boolean;
  cannot_update_reason: string | null;
  updating: boolean;
  last_saved_at: string | null;
  off_since: string | null;
  waiting: { messages: number; from_you: number };
  /** Set until a new bot has talked enough for its first update. */
  first_update: { day: number; days: number } | null;
  /** The memories every chat starts with. */
  in_mind: string[];
  problem: CompanionMemoryProblem | null;
  /** Newest first. */
  updates: CompanionMemoryUpdate[];
}

export interface CompanionMomentsResponse {
  bot_id: string;
  status: CompanionMemoryStatus;
  moments: CompanionMoment[];
  retired: CompanionMoment[];
}

export interface CompanionSourceMessage {
  id: string;
  role: string;
  content: string;
  timestamp: string | number;
  session_id: string | null;
}

export interface SummarizePreviewSession {
  id?: string;
  session_id?: string;
  session_start_time?: string;
  session_end_time?: string;
  start_ts?: string | number;
  end_ts?: string | number;
  // Actual fields returned by llm-bawt GET /v1/history/summarize/preview
  start_timestamp?: number;
  end_timestamp?: number;
  start_time?: string;
  end_time?: string;
  first_message?: string;
  last_message?: string;
  message_count?: number;
  total_messages?: number;
  preview?: string;
  snippet?: string;
  content_preview?: string;
  first_message_preview?: string;
  last_message_preview?: string;
  [key: string]: unknown;
}

export interface SummarizePreviewResponse {
  session_count?: number;
  total_messages?: number;
  sessions?: SummarizePreviewSession[];
  [key: string]: unknown;
}

export interface SummarizeRunResponse {
  sessions_summarized?: number;
  messages_summarized?: number;
  sessions_targeted?: number;
  summaries_replaced?: number;
  summaries_purged?: number;
  messages_restored?: number;
  errors?: unknown[];
  [key: string]: unknown;
}

/** Per-1M-token USD rates surfaced from the model definition (extra.pricing). */
export interface ModelPricing {
  input?: number | null;
  output?: number | null;
  cache_read?: number | null;
  cache_write?: number | null;
}

export interface ModelsResponse {
  object: string;
  data: Array<{
    id: string;
    object: string;
    owned_by: string;
    created: number;
    type?: string;
    model_id?: string | null;
    description?: string | null;
    pricing?: ModelPricing | null;
    /** Long-context pricing tier boundary in input tokens; absent/null = no warning. */
    pricing_threshold?: number | null;
  }>;
}

export interface ModelHarness {
  key: "chat" | "codex" | "claude-code" | "claude-proxy" | "background";
  protocol: "chat-completions" | "responses" | "anthropic-messages" | null;
  proxies: boolean;
  /** False for internal clients (e.g. background jobs) that no bot can run on. */
  bot_runtime?: boolean;
}

export interface CatalogModel {
  id: number;
  key: string;
  vendor: string;
  display_name: string;
  description: string | null;
  default_context_window: number;
  default_tool_support: string | null;
  /** Claude Code auto-compact window; null = global agent_compact_threshold. */
  compact_threshold?: number | null;
  /** Input tokens above which a higher long-context price applies; null = no warning. */
  pricing_threshold?: number | null;
  created_at?: string;
  updated_at?: string;
}

export type CatalogModelWrite = Pick<
  CatalogModel,
  | "vendor"
  | "display_name"
  | "description"
  | "default_context_window"
  | "default_tool_support"
> &
  Partial<Pick<CatalogModel, "compact_threshold" | "pricing_threshold">>;

export interface ModelAccessPath {
  id: number;
  key: string;
  vendor: string;
  protocol: "chat-completions" | "responses" | "anthropic-messages";
  base_url: string | null;
  auth_mechanism: string;
  engine_kind: string | null;
  /** Static provider-owned billing capability. Absent on older servers. */
  billing_mode?: "subscription" | "metered" | "unknown";
  system_prompt_overrides: Record<string, string>;
  /** Credential that owns this path (adapter registry); null for local engines. Read-only. */
  connection?: ModelAccessPathConnection | null;
  /** Whether a bot may be newly assigned to this route. Absent on older servers: the save decides. */
  eligibility?: RouteEligibility;
  created_at?: string;
  updated_at?: string;
}

/**
 * The server's `route_eligibility` verdict for a route. The bot save refuses
 * (409, `reason` as detail) a new or changed endpoint whose route is ineligible.
 */
export interface RouteEligibility {
  eligible: boolean;
  state: string; // local | ok | warning | unconfigured | broken | unknown | untracked
  reason: string | null;
}

export interface ModelAccessPathConnection {
  provider_id: string;
  label: string;
  state: string; // ok | warning | broken | unconfigured | unknown
  detail: string | null;
  /** state is ok or warning. */
  connected: boolean;
}

export interface ModelEndpoint {
  id: number;
  model_id: number;
  access_path_id: number;
  model_key: string;
  model_vendor: string;
  display_name: string;
  access_path_key: string;
  access_vendor: string;
  protocol: ModelAccessPath["protocol"];
  base_url: string | null;
  auth_mechanism: string;
  engine_kind: string | null;
  upstream_model_id: string | null;
  serving_config: Record<string, unknown>;
  context_window_override: number | null;
  /** The model's own window, when the endpoint doesn't override it. */
  default_context_window?: number;
  /** The model's compact size; null follows the global one. */
  compact_threshold?: number | null;
  tool_support_override: string | null;
  pricing: Record<string, unknown> | null;
  legacy_type: string | null;
  /** Credential that owns this endpoint's route; null for local engines. */
  connection?: ModelAccessPathConnection | null;
  /** Whether a bot may be newly assigned to this endpoint. Absent on older servers. */
  eligibility?: RouteEligibility;
  /** Harness a bot of the requested `agent_backend` saves with on this route. */
  harness?: string | null;
  /** Thinking levels the requested runtime can send this model, lightest first ("none" = off). */
  reasoning_efforts?: string[] | null;
}

/**
 * What `PUT /v1/models/catalog/endpoints/{model}/{access}` returns: the raw
 * `model_endpoints` row. It has no joined model or access-path fields
 * (no `model_key`, `display_name`, `access_path_key`, …).
 */
export type ModelEndpointRow = Pick<
  ModelEndpoint,
  | "id"
  | "model_id"
  | "access_path_id"
  | "upstream_model_id"
  | "serving_config"
  | "context_window_override"
  | "tool_support_override"
  | "pricing"
>;

export interface TurnLogListResponse {
  turns: Array<{
    id: string;
    created_at: string;
    request_id?: string;
    model?: string;
    status?: string;
    latency_ms?: number;
    user_prompt?: string;
    response_preview?: string;
    tool_call_count?: number;
    animation?: string | null;
  }>;
  total_count: number;
}

export interface ContextTrendSnapshot {
  turn_id: string;
  bot_id: string;
  created_at: string;
  session_start: "clean" | "seeded";
  resident_tokens: number | null;
  resident_source: string | null;
  cli_total_tokens: number | null;
  tool_result_tokens: number | null;
  categories: Array<{ name: string; tokens: number; is_deferred: boolean }>;
}

/** What the chart can actually show (TASK-1677); absent on older backends. */
export interface ContextTrendCoverage {
  /** Earliest session-start marker for this user on any bot; null = none recorded yet. */
  tracking_since: string | null;
  window_start: string;
  /** Verified first turns for this bot in the window (a lower bound when eligible_is_lower_bound). */
  eligible: number;
  shown: number;
  /** This bot's completed turns in the window that predate tracking; null when unmeasurable. */
  untracked_turns: number | null;
  eligible_is_lower_bound: boolean;
}

export interface ContextTrendResponse {
  latest: ContextTrendSnapshot[];
  series: ContextTrendSnapshot[];
  days: number;
  bot_id: string;
  truncated: boolean;
  coverage?: ContextTrendCoverage;
}

export interface TurnLogDetailResponse {
  id: string;
  created_at: string;
  request_id?: string;
  path?: string;
  stream?: boolean;
  model?: string;
  bot_id?: string;
  user_id?: string;
  status?: string;
  latency_ms?: number;
  user_prompt?: string;
  animation?: string | null;
  request?: unknown;
  response?: unknown;
  tool_calls?: unknown[];
  error_text?: string | null;
  egress_requests?: TurnEgressRequest[];
}

/** One provider-bound request body captured at proxy egress (TASK-502). */
export interface TurnEgressRequest {
  seq: number;
  attempt: number;
  provider?: string | null;
  transport?: string | null;
  model?: string | null;
  body_bytes: number;
  body_sha256: string;
  body_state: string;
  captured_at: string;
  body?: unknown;
}

export interface SettingsResponse {
  settings: Array<{
    scope_type: string;
    scope_id: string;
    key: string;
    value: unknown;
    updated_at?: string | null;
  }>;
  total_count: number;
}

export interface RuntimeSettingsResponse {
  scope_type: string;
  scope_id: string;
  settings: Array<{
    key: string;
    value: unknown;
  }>;
}

// Typed setting registry (TASK-491/507).
export interface ConfigSchemaEntry {
  type: "bool" | "int" | "float" | "str" | "string_list" | "json";
  applies_to: Array<"chat" | "agent">;
  storage: string;
  label: string;
  help: string;
  default: unknown;
  legacy_keys: string[];
  /** Frontend render hint; "model" → render a model-alias picker (TASK-522). */
  ui_widget?: string;
  /** Topic group shown on Settings › Tuning (TASK-3195). */
  group?: string;
}

export interface ConfigSchemaResponse {
  bot_type: "chat" | "agent" | null;
  settings: Record<string, ConfigSchemaEntry>;
  /** Display order of the topic groups. */
  groups?: string[];
}

// Effective-config inspector (TASK-487/507).
export interface EffectiveConfigSection {
  name: string;
  position: number;
  char_len: number;
  source: string;
  gate: string;
}

export interface EffectiveConfigFlag {
  key: string;
  value: unknown;
  source: string;
  storage: string;
  applies_to: string[];
  consumed: boolean;
  label: string;
  note: string;
}

export interface EffectiveConfigResponse {
  bot_id: string;
  user_id: string;
  bot_type: "chat" | "agent";
  model_alias: string;
  model_type: string;
  prompt: {
    total_chars: number;
    section_count: number;
    sections: EffectiveConfigSection[];
  };
  settings: Array<{ key: string; value: unknown; source: string }>;
  flags: EffectiveConfigFlag[];
  downstream_augmentation: Array<{ name: string; appended_by: string; note: string }>;
}

export interface ContextSeedMessage {
  role: string;
  content: string;
  timestamp: number;
}

export interface ContextSeedSizingEntry {
  value: unknown;
  source: string;
}

export interface ContextSeedResponse {
  bot_id: string;
  model: string;
  /** Set when the bot's model can't be resolved for a seed (e.g. a chat-harness
   *  bot whose model falls back to a responses-only endpoint). Budget/messages
   *  are empty in that case; the UI shows a "not previewable" notice. */
  unavailable?: boolean;
  reason?: string;
  /** Which limit stopped the seed growing (TASK-2999). */
  binding_limit?: "raw_cap" | "summary_count" | "budget" | "history" | null;
  budget_tokens: number | null;
  /** Null (like `sizing`) when kept from someone who isn't an admin. */
  budget?: {
    context_window: number;
    effective_reserve: number;
    prompt_budget: number;
  } | null;
  sizing?: {
    history_scope: ContextSeedSizingEntry;
    history_tokens: ContextSeedSizingEntry;
    history_max_age_hours?: ContextSeedSizingEntry;
    summary_count: ContextSeedSizingEntry;
    /** TASK-785: per-message char cap applied to user/assistant seed rows. */
    seed_message_max_chars?: ContextSeedSizingEntry;
  } | null;
  messages: ContextSeedMessage[];
  stats: {
    summary_count: number;
    message_count: number;
    total_count: number;
    /** TASK-785: rows truncated by seed_message_max_chars in this seed. */
    trimmed_count?: number;
    approx_tokens: number;
    oldest_timestamp: number | null;
    newest_timestamp: number | null;
  };
  /** TASK-2892: the working-memory section a fresh session's prompt carries,
   *  from the same render a turn injects. null/absent when none applies. */
  working_memory?: {
    state: "ok" | "empty" | "unavailable" | string;
    items: number;
    tokens: number;
    text: string;
  } | null;
}

export interface ProfileAttributesResponse {
  attributes: Array<{
    id: number;
    category: string;
    key: string;
    value: unknown;
    owner_bot_id?: string | null;
    confidence?: number;
    source?: string;
    created_at?: string;
    updated_at?: string;
  }>;
  total_count: number;
}

export interface ProfileDetail {
  entity_type: string;
  entity_id: string;
  email?: string | null;
  display_name?: string | null;
  description?: string | null;
  color?: string | null;
  avatar?: string | null;
  avatar_render?: string | null;
  /** A bot's next ID, while its new name waits for it to finish (TASK-4564). */
  renaming_to?: string | null;
  summary?: string | null;
  summary_updated_at?: string | null;
  attributes?: Array<{
    id?: number | null;
    category: string;
    key: string;
    value: unknown;
    owner_bot_id?: string | null;
    confidence?: number;
    source?: string | null;
    created_at?: string | null;
    updated_at?: string | null;
  }>;
  created_at?: string | null;
}

export interface ProfilesListResponse {
  profiles: ProfileDetail[];
  total_count: number;
}

export interface BotProfileResponse {
  profiles: Array<{
    slug: string;
    name: string;
    description?: string;
    system_prompt?: string;
    color?: string | null;
    avatar?: string | null;
    default_voice?: string | null;
    requires_memory?: boolean;
    include_in_global_search?: boolean;
    voice_optimized?: boolean;
    uses_tools?: boolean;
    uses_search?: boolean;
    use_home_assistant?: boolean;
    uses_home_assistant?: boolean;
    default_model?: string | null;
    harness?: string | null;
    endpoint_id?: number | null;
    agent_backend?: string | null;
    settings?: BotSettingsConfig;
    /** Assigned bot tags (TASK-1329); null = tags could not be read, never "no tags". */
    tags?: string[] | null;
  }>;
  total_count: number;
}

export interface BotSettingsConfig {
  max_context_tokens?: number;
  max_output_tokens?: number;
  history_duration_seconds?: number;
  history_bridge_messages?: number;
  summarization_session_gap_seconds?: number;
  summarization_min_messages?: number;
  summarization_max_in_context?: number;
  summarization_compact_context?: boolean;
  memory_n_results?: number;
  memory_protected_recent_turns?: number;
  memory_min_relevance?: number;
  memory_dedup_similarity?: number;
  [key: string]: unknown;
}

/** What a bot last ran with on one runtime; session state is never included. */
export interface RuntimeChoice {
  endpoint_id: number;
  secondary_endpoint_id: number | null;
  uses_tools: boolean;
  agent_backend_config: Record<string, unknown>;
}

export interface BotProfileDetail {
  slug: string;
  name: string;
  /** The ID the bot gets for its new name once it is idle (TASK-4564). */
  renaming_to?: string | null;
  description?: string;
  /** Null when the server keeps it from someone who isn't an admin. */
  system_prompt: string | null;
  /** Active persona override (persona id). Null/undefined = using base system_prompt. */
  prompt_override_id?: number | null;
  color?: string | null;
  /** Emoji character or image URL used as the bot's avatar. Null/undefined = gradient fallback. */
  avatar?: string | null;
  avatar_render?: string | null;
  settings?: BotSettingsConfig;
  requires_memory?: boolean;
  include_in_global_search?: boolean;
  voice_optimized?: boolean;
  tts_mode?: boolean;
  include_summaries?: boolean;
  default_voice?: string | null;
  uses_tools?: boolean;
  uses_search?: boolean;
  use_home_assistant?: boolean;
  uses_home_assistant?: boolean;
  default_model?: string | null;
  harness?: string | null;
  endpoint_id?: number | null;
  secondary_endpoint_id?: number | null;
  agent_backend?: string | null;
  agent_backend_config?: {
    session_key?: string;
    effort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
    [key: string]: unknown;
  } | null;
  /** Per runtime ("chat" or an agent backend); absent on older servers. Read-only. */
  last_choice_by_runtime?: Record<string, RuntimeChoice> | null;
  /** Assigned bot tags (TASK-1329); null = tags could not be read, never "no tags". */
  tags?: string[] | null;
}

/** Writable profile fields for `PATCH /v1/bots/{slug}/profile`: only sent keys
 *  change, and an explicit null clears a nullable field. `tags` is a full-set
 *  replace validated against the tag catalog. */
export interface BotProfilePatch {
  name?: string;
  description?: string;
  system_prompt?: string;
  prompt_override_id?: number | null;
  requires_memory?: boolean;
  voice_optimized?: boolean;
  tts_mode?: boolean;
  include_summaries?: boolean;
  uses_tools?: boolean;
  uses_search?: boolean;
  uses_home_assistant?: boolean;
  default_model?: string | null;
  harness?: string | null;
  endpoint_id?: number | null;
  /** Claude Code endpoint for quota fallback; null clears it (TASK-2836). */
  secondary_endpoint_id?: number | null;
  color?: string | null;
  /** Rich color name for the CLI; null or blank clears it. */
  cli_color?: string | null;
  avatar?: string | null;
  default_voice?: string | null;
  agent_backend?: string | null;
  agent_backend_config?: Record<string, unknown> | null;
  tags?: string[];
  /** Compare-and-set: the tag set the caller read; a mismatch is a 409 `tags_changed`. */
  expected_tags?: string[];
  /** Recorded as `assigned_by` on new tag assignments. */
  updated_by?: string;
}

/** Atomic create-only POST. PATCH-only audit/CAS fields are not accepted. */
export type BotCreateRequest = Omit<BotProfilePatch, "expected_tags" | "updated_by"> & {
  slug: string;
  name: string;
  system_prompt: string;
  /** Null only for an outside-agent identity (tagged external and inactive). */
  endpoint_id: number | null;
  tags: string[];
  runtime_settings?: Record<string, unknown>;
};

/** One assignment of a catalog tag; `has_profile` is false for a deleted bot (BOT_TAGS.md §6). */
export interface BotTagUse {
  bot: string;
  has_profile: boolean;
}

/** A bot tag catalog row (TASK-1329, BOT_TAGS.md §8). Behaviour rows are `system`. */
export interface BotTag {
  slug: string;
  name: string;
  description: string;
  kind: "behavior" | "role";
  prompt_key?: string | null;
  capabilities: string[];
  /** Chip color palette key (TASK-1971, `@/lib/botTagColors`); null/absent = automatic. */
  color?: string | null;
  system: boolean;
  used_by: BotTagUse[];
  created_at?: string | null;
  updated_at?: string | null;
}

/** A capability code reads, and what holding it does (TASK-3235). */
export interface BotTagCapability {
  slug: string;
  description: string;
  /** Runtime settings that name this capability. */
  settings?: string[];
}

export interface BotTagCatalogResponse {
  object: "list";
  data: BotTag[];
  capabilities?: BotTagCapability[];
}

export interface BotTagCreate {
  slug: string;
  name: string;
  description?: string;
  capabilities?: string[];
  color?: string | null;
}

/** Only provided fields change; a new `slug` renames the tag atomically (TASK-1249). */
export interface BotTagPatch {
  slug?: string;
  name?: string;
  description?: string;
  capabilities?: string[];
  /** null clears to the automatic color. */
  color?: string | null;
}

/** A switchable, shareable persona (system-prompt override). See TASK-477. */
export interface Persona {
  id: number;
  key: string;
  title: string;
  body: string;
  updated_at?: string | null;
  created_at?: string | null;
}

export type PromptScopeType = "global" | "bot";

export interface PromptRecord {
  key: string;
  title: string;
  category?: string | null;
  format?: string | null;
  body: string;
  scope_type: PromptScopeType | string;
  scope_id?: string | null;
  source?: "code_default" | "db_override" | string;
  provenance?: "product_default" | "tenant_override" | string | null;
  default_version?: string | null;
  effective_version?: string | null;
  default_outdated?: boolean;
  required_vars: string[];
  placeholders: string[];
  metadata?: Record<string, unknown> | null;
  updated_at?: string | null;
  updated_by?: string | null;
  /** Retired built-in prompt: read-only, superseded by `replaced_by`. */
  deprecated?: boolean;
  replaced_by?: string | null;
}

export interface PromptListResponse {
  prompts: PromptRecord[];
  total_count: number;
  filters?: {
    category?: string | null;
    scope_type?: PromptScopeType | string;
    scope_id?: string | null;
    include_defaults?: boolean;
  };
}

/** Prompt index deliberately omits bodies; scoped lists load details on demand. */
export type PromptSummary = Omit<PromptRecord, "body" | "required_vars" | "placeholders" | "metadata"> & {
  body_length: number;
};

export interface PromptIndexResponse {
  prompts: PromptSummary[];
  total_count: number;
}

export interface PromptTemplateValidateResponse {
  valid: boolean;
  required_vars: string[];
  placeholders: string[];
  missing_required: string[];
  unknown_placeholders: string[];
  rendered_preview?: string | null;
  errors: string[];
}

export interface PromptVersion {
  version: number;
  body: string;
  change_note?: string | null;
  created_by?: string | null;
  created_at?: string | null;
}

export interface PromptVersionsResponse {
  key: string;
  scope_type: PromptScopeType | string;
  scope_id?: string | null;
  versions: PromptVersion[];
  total_count: number;
}

export interface PromptSeedDefaultsResponse {
  created: number;
  skipped: number;
  total: number;
  seeded_keys: string[];
}
