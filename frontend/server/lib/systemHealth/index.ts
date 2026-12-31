/**
 * Consolidated system health (TASK-1157).
 *
 * One call — GET /api/system/health — runs every enabled HealthCheck row in
 * parallel and returns a single verdict. Lives in the Hono server on purpose:
 * it shares fate with the dashboard, so the Python voice backend or llm-bawt
 * dying shows up as a red row instead of a dead page. Service observations come
 * from the independent ops health API, never a socket mounted into Hono.
 *
 * The check set is DB-backed (HealthCheck); DEFAULT_HEALTH_CHECKS only seeds
 * an empty table and backs "restore defaults".
 */
export { DEFAULT_HEALTH_CHECKS, tenantDefaultHealthChecks, defaultHealthChecks, INTRODUCED_DEFAULT_SLUGS, isIntroducedDefault } from "./defaults";
export { LEGACY_DOCKER_DEFAULT_HEALTH_CHECKS, RETIRED_DEFAULT_HEALTH_CHECKS, adoptTenantDefaultHealthChecks, pruneRetiredDefaultHealthChecks, upgradeLegacyDockerHealthChecks } from "./conversions";
export { ensureHealthChecksSeeded, addIntroducedDefaults, restoreDefaultHealthChecks, toDefinition, listHealthChecks, syncProviderChecks } from "./checks";
export { evaluateContainer, jsonPathValue, evaluateBodyRules, evaluateHttp, aggregateStatus, evaluateService, RESTART_NOTE_WINDOW_MS, PROVIDER_CHECK_SLUG_PREFIX, evaluateProvider, freshnessTimestamp, partOfService, evaluateHaHistory, sleepReporter, applySleepReports } from "./evaluate";
export { observeService, observeContainer, fetchProviderHealth, type ProviderReport, providerReport, runOne, type ProbeResult, fetchProbe, fetchFailure, pingDatabase } from "./probe";
export { healthForNonAdmin } from "./nonAdmin";
export { trackSince, dropUndeployed, definitionSignature, resetIntervalResults, runSystemHealth } from "./run";
export { SYSTEM_HEALTH_INTERVAL_MS, SYSTEM_HEALTH_CACHE_MS, invalidateSystemHealthCache, verdictSignature, setVerdictPublisher, getSystemHealth, refreshOnOpsChange, inventorySignature, nextProviderSyncDelayMs, llmHealthChanges, nextOpsWatchBackoffMs, watchOpsHealthChanges, startSystemHealthTimer } from "./watch";
