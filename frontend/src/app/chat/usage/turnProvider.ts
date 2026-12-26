import { useQuery } from "@tanstack/react-query";
import { toolsApi } from "@/app/tools/api";
import { accessPathQualifier, providerDisplayName, type AccessPathLike } from "@/app/models/modelProviders";
import type { TurnAccessPath } from "../messageTypes";

/** Who served a turn: vendor key (icon), vendor name, and the access route. */
export interface TurnProvider {
  vendor: string;
  name: string;
  route: string;
  key: string | null;
  billingMode: "subscription" | "metered" | "unknown";
}

/** Access-path key from an endpoint ref (`gpt-6-sol@openai-oauth` → `openai-oauth`). */
export function accessPathKey(model: string | null | undefined): string | null {
  const at = model?.indexOf("@") ?? -1;
  if (!model || at <= 0) return null;
  return model.slice(at + 1).trim() || null;
}

/** Display form of access-path facts — through the same formatter the model admin uses. */
export function turnProviderFromAccess(access: AccessPathLike & { key?: string }): TurnProvider {
  return {
    vendor: access.vendor,
    name: providerDisplayName(access.vendor),
    route: accessPathQualifier(access),
    key: access.key ?? null,
    billingMode: access.billing_mode ?? "unknown",
  };
}

/**
 * Resolve a turn's provider. A finished turn carries the access path frozen
 * into its turn log at write time — that is authoritative and needs no fetch.
 * Live turns and rows that predate the snapshot fall back to the current model
 * catalog (one shared cached query) by the ref's access-path key. Null when
 * neither knows it.
 */
export function useTurnProvider(
  model: string | null | undefined,
  frozen: TurnAccessPath | null | undefined,
  enabled = true,
): TurnProvider | null {
  // Legacy snapshots retain their identity, but may need the same route's
  // newly added billing capability. Never borrow the bot's current route.
  const key = enabled && (!frozen || frozen.billing_mode == null)
    ? frozen?.key ?? accessPathKey(model) : null;
  const { data } = useQuery({
    queryKey: ["model-catalog", "access-paths"],
    queryFn: () => toolsApi.getModelAccessPaths(),
    enabled: key != null,
    staleTime: 10 * 60_000,
  });
  if (!enabled) return null;
  const access = key ? data?.access_paths.find((candidate) => candidate.key === key) : undefined;
  if (frozen) return turnProviderFromAccess({
    ...frozen, billing_mode: frozen.billing_mode ?? access?.billing_mode,
  });
  return access ? turnProviderFromAccess(access) : null;
}
