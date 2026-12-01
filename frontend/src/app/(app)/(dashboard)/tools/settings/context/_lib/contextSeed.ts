import type { ContextSeedResponse } from "@/app/tools/api";

export interface LoadedSeed {
  seed: ContextSeedResponse | null;
  /** Why the seed could not be loaded; the settings list still renders. */
  seedError: string | null;
}

/** Loads the /new seed without failing the whole view, but keeps the error visible. */
export async function loadContextSeed(fetchSeed: () => Promise<ContextSeedResponse>): Promise<LoadedSeed> {
  try {
    return { seed: await fetchSeed(), seedError: null };
  } catch (e) {
    return { seed: null, seedError: e instanceof Error && e.message ? e.message : "Failed to load the context seed" };
  }
}
