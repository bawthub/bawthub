import { ApiError, requestJson } from "@/lib/apiClient";
import { asSentence } from "@/lib/asSentence";

export type PurgeScope = "delete_profile_and_purge_data" | "purge_data";

export interface BotPurgePreview {
  schema_version: 2;
  scope_version: string;
  scope: PurgeScope;
  execution_enabled: true;
  scope_fingerprint: string;
  slug: string;
  storage_id: string;
  profile_version: { state: "present" | "absent" | "unknown"; fingerprint: string | null };
  storage_ownership: {
    status: "ambiguous" | "incomplete" | "unproven_profileless" | "observed_unique";
    candidate_count: number;
    candidate_fingerprint: string;
    missing_sources: string[];
    reason: string;
  };
  snapshot: "local_database_observation_only";
  limitations: string[];
  inventory: PurgeInventoryEntry[];
  manifest_digest: string;
}

export interface PurgeInventoryEntry {
  key: string;
  store: "local_postgresql" | "outside_counted_scope";
  table: string | null;
  disposition: "deleted" | "retained" | "unknown";
  count: number | null;
  coverage: "observed" | "missing_table_or_columns" | "ambiguous_ownership" | "not_inspected";
  reason: string;
  observed_storage_count?: number;
}

/** Server receipt of a committed purge (TASK-2045). */
export interface PurgeReceipt {
  slug: string;
  action: PurgeScope;
  manifest_digest: string;
  profile_deleted: boolean;
  deleted_rows: Record<string, number>;
  retained: Array<{ key: string; store: string; count: number | null; reason: string }>;
  /** TASK-3403: BawtHub's own rows, removed in a second step; null from an older llm-bawt. */
  bawthub_cleanup: { status: "done" | "failed"; retry?: string } | null;
}

class InvalidPreview extends Error {}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const nonblank = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const hash = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const strings = (v: unknown) => Array.isArray(v) && v.every(nonblank);
function requireContract(ok: unknown): asserts ok {
  if (!ok) throw new InvalidPreview("This server returned a preview this page can't read. Nothing was deleted.");
}

/** Validate the exact scope requested; an unexpected shape never reaches the delete button. */
export function parsePurgePreview(value: unknown, slug: string, scope: PurgeScope): BotPurgePreview {
  requireContract(record(value));
  requireContract(value.schema_version === 2 && nonblank(value.scope_version)
    && value.scope === scope && value.execution_enabled === true);
  requireContract(value.slug === slug.trim().toLowerCase() && nonblank(value.storage_id)
    && value.snapshot === "local_database_observation_only");
  requireContract(hash(value.scope_fingerprint) && hash(value.manifest_digest) && strings(value.limitations));
  const profile = value.profile_version;
  requireContract(record(profile) && ["present", "absent", "unknown"].includes(String(profile.state)));
  requireContract(profile.state === "present" ? hash(profile.fingerprint) : profile.fingerprint === null);
  const ownership = value.storage_ownership;
  requireContract(record(ownership) && ["ambiguous", "incomplete", "unproven_profileless", "observed_unique"].includes(String(ownership.status)));
  requireContract(count(ownership.candidate_count) && hash(ownership.candidate_fingerprint)
    && strings(ownership.missing_sources) && nonblank(ownership.reason));
  requireContract(Array.isArray(value.inventory) && value.inventory.length > 0);
  const keys = new Set<string>();
  for (const row of value.inventory) {
    requireContract(record(row) && nonblank(row.key) && !keys.has(row.key));
    keys.add(row.key);
    requireContract(["local_postgresql", "outside_counted_scope"].includes(String(row.store))
      && (row.table === null || nonblank(row.table)) && nonblank(row.reason));
    requireContract(["deleted", "retained", "unknown"].includes(String(row.disposition))
      && ["observed", "missing_table_or_columns", "ambiguous_ownership", "not_inspected"].includes(String(row.coverage)));
    requireContract(row.disposition === "unknown" ? row.count === null : count(row.count));
    requireContract(row.observed_storage_count === undefined || count(row.observed_storage_count));
  }
  return value as unknown as BotPurgePreview;
}

export type PreviewObservation =
  | { slug: string; phase: "loading" }
  | { slug: string; phase: "error"; message: string }
  | { slug: string; phase: "ready"; preview: BotPurgePreview };

const previewUrl = (slug: string, scope: PurgeScope) =>
  `/api/chat/proxy/v1/bots/${encodeURIComponent(slug)}/purge-preview${scope === "delete_profile_and_purge_data" ? "?delete_profile=true" : ""}`;

/** One opening/refresh owns one request. Cleanup also ignores late success/error
 * from fetch implementations that do not honor AbortSignal. No cached result is
 * retained during loading/failure or resurrected after closing/target switching.
 */
export function startPreviewObservation(
  slug: string,
  publish: (state: PreviewObservation) => void,
  scope: PurgeScope = "delete_profile_and_purge_data",
): () => void {
  const target = slug.trim().toLowerCase();
  const controller = new AbortController();
  let active = true;
  publish({ slug: target, phase: "loading" });
  void requestJson<unknown>(previewUrl(target, scope), {
    method: "GET", signal: controller.signal,
  }).then((raw) => {
    if (active) publish({ slug: target, phase: "ready", preview: parsePurgePreview(raw, target, scope) });
  }).catch((error: unknown) => {
    if (active) publish({ slug: target, phase: "error", message: error instanceof InvalidPreview
      ? error.message : "Preview unavailable. Nothing was deleted. Refresh to retry." });
  });
  return () => { active = false; controller.abort(); };
}

/** Why a delete didn't confirm. A typed server refusal means nothing was
 * deleted; code "unknown" means the outcome is not known (the server may have
 * committed before the reply was lost or unreadable). */
export type PurgeRefusal = { status: number; code: string; message: string };

const UNKNOWN_OUTCOME: Record<PurgeScope, string> = {
  delete_profile_and_purge_data: "The server didn't confirm the result, so the bot may or may not have been deleted. "
    + "Reload the Bots page to check before trying again.",
  purge_data: "The server didn't confirm the result, so the data may or may not have been purged. "
    + "Refresh the preview to check before trying again.",
};

class OutcomeUnknown extends Error {}

export function purgeRefusal(error: unknown, scope: PurgeScope): PurgeRefusal {
  if (error instanceof ApiError && record(error.detail) && nonblank(error.detail.code) && nonblank(error.detail.message)) {
    return { status: error.status, code: error.detail.code, message: error.detail.message };
  }
  // Turned away by the route guard, before the purge route ran.
  if (error instanceof ApiError && error.code && (error.status === 401 || error.status === 403)) {
    return { status: error.status, code: error.code, message: `${asSentence(error.message)} Nothing was deleted.` };
  }
  return { status: error instanceof ApiError ? error.status : 0, code: "unknown", message: UNKNOWN_OUTCOME[scope] };
}

/** The delete route wraps the receipt in `{success, slug, purge}`, the purge route returns it bare. Anything else is an unknown outcome. */
export function parsePurgeReceipt(value: unknown, preview: BotPurgePreview): PurgeReceipt {
  const deletes = preview.scope === "delete_profile_and_purge_data";
  const receipt = deletes && record(value) ? value.purge : value;
  const ok = record(receipt) && receipt.slug === preview.slug && receipt.action === preview.scope
    && receipt.manifest_digest === preview.manifest_digest && receipt.profile_deleted === deletes
    && record(receipt.deleted_rows) && Object.values(receipt.deleted_rows).every(count)
    && Array.isArray(receipt.retained) && receipt.retained.every((row) => record(row) && nonblank(row.key));
  if (!ok) throw new OutcomeUnknown(UNKNOWN_OUTCOME[preview.scope]);
  const cleanup = record(value) && record(value.bawthub_cleanup) ? value.bawthub_cleanup : null;
  const bawthub_cleanup = !cleanup ? null
    : cleanup.status === "done" ? { status: "done" as const }
    // Anything but a confirmed "done" counts as failed, so it's never hidden.
    : { status: "failed" as const, ...(nonblank(cleanup.retry) ? { retry: cleanup.retry } : {}) };
  return { ...(receipt as unknown as Omit<PurgeReceipt, "bawthub_cleanup">), bawthub_cleanup };
}

/** Run exactly what this preview showed, in one server transaction: delete the bot and its data, or only its data. */
export async function confirmPurge(preview: BotPurgePreview): Promise<PurgeReceipt> {
  const bot = `/api/chat/proxy/v1/bots/${encodeURIComponent(preview.slug)}`;
  const digest = encodeURIComponent(preview.manifest_digest);
  const raw = preview.scope === "purge_data"
    ? await requestJson<unknown>(`${bot}/purge-data?manifest_digest=${digest}`, { method: "POST" })
    : await requestJson<unknown>(`${bot}/profile?purge=true&manifest_digest=${digest}`, { method: "DELETE" });
  return parsePurgeReceipt(raw, preview);
}
