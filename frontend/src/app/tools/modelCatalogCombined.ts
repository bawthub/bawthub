import type { ModelEndpoint } from "./api";

/** Route-level fields the combined model editor shows, prefilled from the first route. */
export type CombinedRouteFields = {
  upstream_model_id: string;
  repo_id: string;
  filename: string;
  tool_support: string;
  price_in: string;
  price_out: string;
  price_cache_read: string;
  price_cache_write: string;
};

const PRICE_FIELDS = [
  ["price_in", "input"],
  ["price_out", "output"],
  ["price_cache_read", "cache_read"],
  ["price_cache_write", "cache_write"],
] as const;

/** Parse the four price inputs; returns an error message for a bad value. */
export function parseCombinedPricing(form: CombinedRouteFields): { pricing: Record<string, number> | null } | { error: string } {
  const pricing: Record<string, number> = {};
  for (const [field, key] of PRICE_FIELDS) {
    const raw = form[field].trim();
    if (!raw) continue;
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount < 0) return { error: `${key.replace("_", " ")} pricing must be a non-negative number.` };
    pricing[key] = amount;
  }
  return { pricing: Object.keys(pricing).length ? pricing : null };
}

const changed = (form: CombinedRouteFields, initial: CombinedRouteFields, fields: ReadonlyArray<keyof CombinedRouteFields>) =>
  fields.some((field) => form[field].trim() !== initial[field].trim());

/** Apply only the individually edited price keys to this route's own pricing. */
function mergedPricing(own: ModelEndpoint["pricing"], form: CombinedRouteFields, initial: CombinedRouteFields, parsed: Record<string, number> | null) {
  const next: Record<string, unknown> = { ...(own ?? {}) };
  let touched = false;
  for (const [field, key] of PRICE_FIELDS) {
    if (!changed(form, initial, [field])) continue;
    touched = true;
    if (parsed && key in parsed) next[key] = parsed[key];
    else delete next[key];
  }
  if (!touched) return own;
  return Object.keys(next).length ? next : null;
}

/** A local engine that loads a GGUF file. Ollama serves models by name instead. */
export function isGgufRoute(route: Pick<ModelEndpoint, "engine_kind">): boolean {
  return Boolean(route.engine_kind) && route.engine_kind !== "ollama";
}

/**
 * The PUT body for one route after a combined-editor save. The form is filled from the
 * first route, so a field the user left untouched keeps each route's own value; only a
 * field the user actually edited is applied to every route.
 */
export function combinedRoutePayload(route: ModelEndpoint, form: CombinedRouteFields, initial: CombinedRouteFields, pricing: Record<string, number> | null) {
  const serving = { ...route.serving_config };
  if (isGgufRoute(route)) {
    if (changed(form, initial, ["repo_id"])) serving.repo_id = form.repo_id.trim();
    if (changed(form, initial, ["filename"])) serving.filename = form.filename.trim();
  }
  return {
    endpoint_id: route.id,
    upstream_model_id: isGgufRoute(route) ? null
      : changed(form, initial, ["upstream_model_id"]) ? form.upstream_model_id.trim() || null : route.upstream_model_id,
    serving_config: serving,
    pricing: mergedPricing(route.pricing, form, initial, pricing),
    context_window_override: route.context_window_override,
    tool_support_override: changed(form, initial, ["tool_support"]) ? form.tool_support.trim() || null : route.tool_support_override,
    legacy_type: route.legacy_type,
  };
}
