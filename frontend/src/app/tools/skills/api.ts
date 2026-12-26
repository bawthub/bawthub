// Skills client (TASK-1309): llm-bawt's /v1/skills routes through the chat proxy.
// Skill content is read-only (authored in git); these calls read it and edit
// which bots get which skills, and how. Every resolution rule stays in llm-bawt.

import { ApiError, requestJson } from "@/lib/apiClient";
import { q } from "../api";

const BASE = "/api/chat/proxy/v1/skills";

/**
 * Rows are exceptions to "every skill the harness finds is on": `disable` hides
 * one, `inject` puts its body in the system prompt, `enable` re-allows a skill a
 * lower layer disables. Precedence: bot > tag > global ("all bots") > default.
 */
export type SkillMode = "enable" | "disable" | "inject";
export type ScopeType = "bot" | "tag" | "global";

/** The one scope_id a global ("all bots") row carries. */
export const GLOBAL_SCOPE_ID = "*";

export interface SkillCatalogEntry {
  ref: string;
  name: string;
  description: string;
  source: string;
  token_estimate: number | null;
  content_sha: string | null;
  file_count: number;
  assignments: { bot: number; tag: number };
  /** The "all bots" rule's mode, or null when there is none. */
  global_mode: SkillMode | null;
}

export interface HarnessCapabilities {
  harness: string;
  supported: boolean;
  injection: "persistent" | "until_first_compaction" | "not_applied" | string;
  listing: "allow_list" | "deny_list_complement" | "none" | string;
  reinject_on_resume: "yes" | "no" | "unverified" | string;
}

export interface SkillProvenance {
  source: string;
  path: string;
  repo: string | null;
  repo_path: string | null;
  commit: string | null;
  committed_at: string | null;
}

export interface SkillFileNode {
  path: string;
  size: number;
}

export interface SkillTree {
  ref: string;
  provenance: SkillProvenance;
  files: SkillFileNode[];
}

export interface SkillFile {
  ref: string;
  path: string;
  size: number;
  text: string;
}

export interface SkillAssignment {
  scope_type: ScopeType;
  scope_id: string;
  skill_ref: string;
  mode: SkillMode;
  position: number;
  updated_by: string | null;
}

export interface SkillCaps {
  per_skill: number;
  total: number;
}

/** A protected bot: nothing about its skills is exposed or editable. */
export interface LockedBotSummary {
  slug: string;
  locked: true;
}

export interface BotSkillSummary {
  slug: string;
  locked: false;
  bot_type: string;
  harness: string | null;
  supported: boolean;
  bundle: string | null;
  row_count: number;
  disabled_count: number;
  /** Disables exist but the skill catalog couldn't be read, so none apply. */
  catalog_unreadable: boolean;
  injected_count: number;
  injected_tokens: number;
  over_cap: string[];
  /** The bot's full effective view, as `skillsApi.bot` returns it. */
  view: BotSkillsView;
}

export interface BotsSkillOverview {
  caps: SkillCaps;
  tags_available: boolean;
  bots: Array<LockedBotSummary | BotSkillSummary>;
}

export type SkipReason =
  | "protected_bot"
  | "unsupported_harness"
  | "not_in_bundle"
  | "source_missing"
  | "over_cap"
  | "no_effect"
  | "catalog_unreadable";

export interface ResolvedSkill {
  ref: string;
  mode: SkillMode;
  /** "bot" for the bot's own row, "tag:<slug>" for the tag rule that won, "global" for the all-bots rule. */
  origin: string;
  position: number;
  source: string;
  applied: boolean;
  reason: SkipReason | null;
  tokens: number | null;
  content_sha: string | null;
}

export interface BotSkillsView {
  slug: string;
  locked: boolean;
  harness: string | null;
  bundle: string | null;
  capabilities: HarnessCapabilities;
  caps: SkillCaps;
  tags: string[];
  entries: ResolvedSkill[];
  injected_tokens?: number;
  catalog_unreadable: boolean;
  manifest: unknown;
}

export interface OverCapBot {
  bot: string;
  refs: string[];
  injected_tokens: number;
  per_skill_cap: number;
  total_cap: number;
}

export interface OverCapDetail {
  code: "over_cap";
  bots: OverCapBot[];
  message: string;
}

/** The typed 409 a write returns when it would push a bot over a cap. */
export function overCapDetail(error: unknown): OverCapDetail | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const detail = error.detail as Partial<OverCapDetail> | null;
  if (!detail || detail.code !== "over_cap" || !Array.isArray(detail.bots)) return null;
  return detail as OverCapDetail;
}

const ref = (value: string) => encodeURIComponent(value);

export const skillsApi = {
  catalog: async () => (await requestJson<{ data: SkillCatalogEntry[] }>(BASE)).data,
  harnesses: async () => (await requestJson<{ data: HarnessCapabilities[] }>(`${BASE}/harnesses`)).data,
  tree: (skill: string) => requestJson<SkillTree>(`${BASE}/catalog/${ref(skill)}/tree`),
  file: (skill: string, path: string) =>
    requestJson<SkillFile>(`${BASE}/catalog/${ref(skill)}/file?${q({ path })}`),
  assignments: async (scope?: { scope_type?: ScopeType; scope_id?: string }) =>
    (await requestJson<{ data: SkillAssignment[] }>(`${BASE}/assignments?${q({ ...scope })}`)).data,
  bots: () => requestJson<BotsSkillOverview>(`${BASE}/bots`),
  bot: (slug: string) => requestJson<BotSkillsView>(`${BASE}/bots/${ref(slug)}`),
  putAssignment: (row: Omit<SkillAssignment, "updated_by"> & { updated_by?: string | null }) =>
    requestJson<SkillAssignment>(`${BASE}/assignments`, { method: "PUT", body: JSON.stringify(row) }),
  deleteAssignment: (scope_type: ScopeType, scope_id: string, skill_ref: string) =>
    requestJson<unknown>(`${BASE}/assignments?${q({ scope_type, scope_id, skill_ref })}`, { method: "DELETE" }),
};

// -- Skill sources (TASK-2534) ------------------------------------------------
// Git repositories the skills come from. Each source pins a revision; check
// stages the remote one and reports the diff, update activates it, rollback
// returns to the previous pin. The image bundle fills in anything no source has.

export interface SkillSource {
  id: string;
  label: string;
  kind: string;
  url: string;
  ref: string | null;
  subdir: string | null;
  credential: "none" | "github" | string;
  priority: number;
  builtin: boolean;
  /** Saved revision. */
  active_revision: string | null;
  /** Revision bots read now; differs from active_revision while pending. */
  effective_revision?: string | null;
  pending?: boolean;
  previous_revision: string | null;
  latest_revision: string | null;
  update_available: boolean;
  last_checked_at: string | null;
  last_error: string | null;
  skills: string[];
  shadowed: string[];
  updated_by: string | null;
  updated_at: string | null;
}

export interface SkillChanges {
  added: string[];
  changed: string[];
  removed: string[];
  unchanged: string[];
}

export interface SkillSourcesView {
  sources: SkillSource[];
  /** Removed sources whose skills still serve until the change applies. */
  pending_removals?: { id: string; skills: string[] }[];
  bundled: string[];
}

export interface SourceCheck {
  source: SkillSource;
  active_revision: string | null;
  latest_revision: string;
  changes: SkillChanges;
  collisions: string[];
}

export interface NewSkillSource {
  label: string;
  url: string;
  ref?: string | null;
  subdir?: string | null;
  credential?: "none" | "github";
}

const SOURCES = `${BASE}/sources`;
const post = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });

export const skillSourcesApi = {
  list: () => requestJson<SkillSourcesView>(SOURCES),
  add: (source: NewSkillSource) =>
    requestJson<{ source: SkillSource; changes: SkillChanges }>(SOURCES, post(source)),
  check: (id: string) => requestJson<SourceCheck>(`${SOURCES}/${ref(id)}/check`, post({})),
  /** Activates exactly the revision a check staged; a newer remote never slips in. */
  update: (id: string, revision: string) =>
    requestJson<{ source: SkillSource; changes: SkillChanges }>(`${SOURCES}/${ref(id)}/update`, post({ revision })),
  rollback: (id: string) =>
    requestJson<{ source: SkillSource; changes: SkillChanges }>(`${SOURCES}/${ref(id)}/rollback`, post({})),
  remove: (id: string) => requestJson<{ removed: string; skills: string[] }>(`${SOURCES}/${ref(id)}`, { method: "DELETE" }),
};
