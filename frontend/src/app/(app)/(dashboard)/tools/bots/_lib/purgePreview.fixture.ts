import type { BotPurgePreview } from "./purgePreview";

/** Synthetic, network-isolated contract data. Never a real bot/profile. */
export function purgePreviewFixture(slug = "fixture-alpha"): BotPurgePreview {
  return {
    schema_version: 2, scope_version: "bot-purge/3", scope: "delete_profile_and_purge_data",
    execution_enabled: true, scope_fingerprint: "a".repeat(64), slug, storage_id: slug.replaceAll("-", ""),
    profile_version: { state: "present", fingerprint: "b".repeat(64) },
    storage_ownership: { status: "observed_unique", candidate_count: 1, candidate_fingerprint: "c".repeat(64), missing_sources: [], reason: "Observed evidence is not an exhaustive ownership registry." },
    snapshot: "local_database_observation_only", manifest_digest: "d".repeat(64),
    limitations: ["Counts overlap; do not sum them.", "Equal-count changes can preserve the digest; no freshness, confirmation or atomicity guarantee."],
    inventory: [
      { key: "sessions", store: "local_postgresql", table: "sessions", disposition: "deleted", count: 0, coverage: "observed", reason: "Conditional selection; zero is measured for this synthetic fixture." },
      { key: "bot_profile_tags", store: "local_postgresql", table: "bot_profile_tags", disposition: "deleted", count: 2, coverage: "observed", reason: "All tag assignments are deleted with the data." },
      { key: "pending_session_events", store: "local_postgresql", table: "new_session_event_outbox", disposition: "retained", count: 2, coverage: "observed", reason: "Pending operational events are retained, not drained." },
      { key: "object_storage_and_media", store: "outside_counted_scope", table: null, disposition: "unknown", count: null, coverage: "not_inspected", reason: "Shared media ownership and physical bytes are uninspected." },
    ],
  };
}
