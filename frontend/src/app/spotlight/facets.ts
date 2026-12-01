"use client";

/**
 * Shared Spotlight facet definitions.
 *
 * Facets that more than one provider honors live here so their `id`s (the
 * values carried in `SearchOptions` and forwarded to the backend) can't
 * drift apart. Provider-specific facets (e.g. Messages' fts/trgm match
 * modes) stay in their own provider file.
 */

import type { TimeRange } from "./SearchProvider";

/** Lower-bound time windows. Shared by every provider that can filter by a
 *  timestamp (Messages by `timestamp`, Tasks by `updatedAt`). The `id`s are
 *  resolved to an absolute `SearchOptions.since` by Spotlight; declaring the
 *  same set in multiple providers dedupes by `id` when the chips are merged. */
export const TIME_RANGES: TimeRange[] = [
  { id: "24h", label: "24h", description: "Last 24 hours", sinceSecondsAgo: 86_400 },
  { id: "7d", label: "7d", description: "Last 7 days", sinceSecondsAgo: 86_400 * 7 },
  { id: "30d", label: "30d", description: "Last 30 days", sinceSecondsAgo: 86_400 * 30 },
  { id: "all", label: "All", description: "All time — no lower bound", sinceSecondsAgo: null },
];
