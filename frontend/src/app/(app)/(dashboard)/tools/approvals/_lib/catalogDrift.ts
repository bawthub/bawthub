/**
 * llm-bawt's read-only seed-versus-live catalog report (TASK-1861):
 * GET /v1/ops/catalog-drift. Nothing here writes to the catalog.
 */

export type DriftStatus = "clean" | "missing" | "seed_changed" | "install_override" | "operator_override";

export interface DriftDifference {
  path: string;
  kind: "missing" | "added" | "changed";
  seed?: unknown;
  live?: unknown;
}

export interface DriftEntry {
  slug: string;
  status: DriftStatus;
  version?: number;
  script_hash?: string | null;
  updated_by?: string | null;
  updated_at?: string | null;
  soft_deleted?: boolean;
  differences: DriftDifference[];
  missing_paths: string[];
}

export interface DriftReport {
  operations: DriftEntry[];
  live_only: string[];
  counts: Partial<Record<DriftStatus, number>>;
  rows_missing_seeded_keys: number;
}

export const STATUS_LABEL: Record<DriftStatus, string> = {
  clean: "Matches seed",
  missing: "Not in catalog",
  seed_changed: "Seed changed since added",
  install_override: "Changed by installer",
  operator_override: "Changed by operator",
};

/** Rows worth showing: anything not clean, rows lacking seeded keys first. */
export function driftRows(report: DriftReport): DriftEntry[] {
  return report.operations
    .filter((e) => e.status !== "clean")
    .sort((a, b) => Number(b.missing_paths.length > 0) - Number(a.missing_paths.length > 0)
      || a.slug.localeCompare(b.slug));
}

export function formatValue(value: unknown): string {
  if (value === undefined) return "—";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}
