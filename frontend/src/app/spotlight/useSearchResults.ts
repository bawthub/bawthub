import { useEffect, useMemo, useState } from "react";
import type { SearchProvider, SearchProviderResult, SearchResult } from "./SearchProvider";
import { sortSearchResults } from "./searchState";

export interface SearchSection {
  provider: SearchProvider;
  results: SearchResult[];
  totalCount: number;
  loading: boolean;
  error: boolean;
  more: () => void;
  retry: () => void;
}

export interface SearchRequest {
  query: string;
  debounced: string;
  open: boolean;
  sources: string[];
  matchMode: string;
  sortBy: string;
  since?: number;
}

/** Each source has its own cancellation, pagination and retry lifecycle. Results
 * are tagged to their exact request so old rows never remain clickable while typing. */
export function useProviderResults(provider: SearchProvider, request: SearchRequest): SearchSection {
  const { query, debounced, open, sources, matchMode, sortBy, since } = request;
  const local = provider.id === "locations";
  const selected = sources.includes(provider.id);
  const enabled = open && selected && (local || provider.searchEmpty || Boolean(query)) && (!provider.match || provider.match(query));
  const ready = local || query === debounced;
  const initialLimit = local ? (sources.length > 1 ? 3 : 8) : 6;
  const base = JSON.stringify([query, local ? null : matchMode, local ? null : sortBy, local ? null : since, initialLimit]);
  const [page, setPage] = useState({ base: "", limit: initialLimit });
  const limit = page.base === base ? page.limit : initialLimit;
  const [attempt, setAttempt] = useState(0);
  const key = `${base}:${limit}:${attempt}`;
  const [state, setState] = useState<{ key: string; base: string; provider: SearchProvider; data?: SearchProviderResult; error?: boolean }>();

  useEffect(() => {
    if (!enabled || !ready) return;
    const controller = new AbortController();
    provider.search(query, {
      signal: controller.signal, limit,
      ...(!local ? { matchMode, sortBy, since } : {}),
    }).then((data) => {
      if (!controller.signal.aborted) setState({ key, base, provider, data });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn(`[Spotlight] ${provider.id} search failed`, error);
      setState((previous) => ({ key, base, provider, error: true,
        data: previous?.base === base && previous.provider === provider ? previous.data : undefined }));
    });
    return () => controller.abort();
  }, [enabled, ready, provider, query, limit, local, matchMode, sortBy, since, key, base]);

  const current = enabled && ready && state?.base === base && state.provider === provider ? state : undefined;
  const settled = current?.key === key;
  const results = useMemo(() => sortSearchResults(current?.data?.results ?? [], local ? "relevance" : sortBy), [current, local, sortBy]);
  return {
    provider, results, totalCount: current?.data?.totalCount ?? results.length,
    loading: Boolean(enabled && !settled), error: Boolean(settled && current?.error),
    more: () => setPage({ base, limit: limit + 20 }), retry: () => setAttempt((value) => value + 1),
  };
}
