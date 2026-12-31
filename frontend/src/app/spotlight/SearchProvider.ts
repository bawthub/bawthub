"use client";

/**
 * Spotlight Search — provider interface.
 *
 * A "provider" is a single source of searchable content (messages, agent
 * tasks, projects, tools pages, files, …). Every provider exposes the same
 * shape so the Spotlight dropdown can render results without knowing what
 * kind of thing it's looking at.
 *
 * Adding a new content type is a single file: implement `SearchProvider`,
 * append it to `providers/index.ts`. No changes to the dropdown, the
 * modal, the keyboard nav, or any other provider.
 *
 * Conventions:
 *   - `id` is a stable string ("messages" | "tasks" | "projects" | …).
 *     Never renumber.
 *   - Providers must honor `signal` — the dropdown aborts the previous
 *     query on every keystroke.
 *   - Results are pure data. No JSX. Rendering is the dropdown's job so a
 *     global redesign touches one file.
 *   - `href` is the canonical deep-link into the source surface. The
 *     provider owns the URL shape (e.g. `/chat/<bot>?message=<id>`).
 *
 * Facet model (mode / sort / time):
 *   Providers declare which facets they honor; Spotlight renders only the
 *   facets that the currently-active providers actually support. So:
 *     - MessagesProvider declares Words/Exact match modes →  toggle shows.
 *     - A TasksProvider that doesn't care about modes omits `matchModes`
 *       →  the toggle hides when only Tasks results are showing.
 *   `SearchOptions` carries the active facet values. Providers ignore
 *   fields they don't recognize, so adding a new global facet doesn't
 *   require touching every provider.
 */

import type { LucideIcon } from "lucide-react";
import type { TaskStatus } from "@/lib/taskStatuses";

export interface SearchResult {
  /** Unique within the provider. */
  id: string;
  /** Primary line shown in the result row. */
  title: string;
  /** Secondary line (snippet, path, etc.). Optional. */
  subtitle?: string;
  /** Full plain text behind a truncated `subtitle` (e.g. the whole message), shown
   *  when the row expands inline. Rendered as text, never markup. Optional. */
  detail?: string;
  /** Attributed author identity (messages). Lets a row tell the conversation's
   *  bot apart from a user who happens to share its display name. Optional. */
  author?: { type: string; id: string };
  /** Task identity (tasks provider): rendered as a leading `TaskTag` plus a
   *  separate status badge, so neither is repeated in `subtitle`. Optional. */
  task?: {
    shortId: string;
    status: TaskStatus;
    /** TASK-1401: with an id, the row shows a one-click Focus (or its #rank). */
    id?: string;
    focusRank?: number | null;
    /** TASK-4931: its labels, each a button that filters by it. */
    labels?: readonly string[];
  };
  /** Small tag at the row right (bot slug, project name, …). Optional. */
  badge?: string;
  /** Hex color for the badge background tint. Optional. */
  badgeColor?: string;
  /** Navigation target. Provider owns the format. */
  href: string;
  /** Optional in-place action. When present, Spotlight runs this instead of
   *  navigating to `href` (which stays as the shareable deep-link fallback).
   *  Use for results that should open a modal/popover without leaving the
   *  current page — e.g. the shared task detail modal. */
  onSelect?: () => void;
  /** Used for sub-sorting within a provider. Optional. */
  timestamp?: number | string;
  /** Optional cross-provider relevance score, 0–1ish. */
  score?: number;
  /** Paste-to-bot reference copied via the row's copy icon: an inline gist
   *  (the message text, task title, project name) followed by a tool call
   *  that maps 1:1 onto an existing tool for additional detail. E.g.
   *  `Message from byte: "…" — messages_get_by_id(bot_id="byte", message_id="abc", before=0, after=5)`,
   *  `TASK-237 "…" — tasks_get("TASK-237")`. The bot gets the gist immediately
   *  and can run the call to pull the full item (plus surrounding messages for
   *  the message tool). Omit → no copy icon on the row. */
  copyRef?: string;
  /** Destination presentation, sourced from the dynamic navigation catalog. */
  location?: { external: boolean; icon: string };
  /** A durable conversation, never a request to create/activate a new session. */
  session?: { botId: string; userId: string; status: "active" | "archived" };
}

/** A provider-declared match strategy (e.g. fts vs trgm for messages, or
 *  title-only vs all-fields for tasks). The `id` is the value carried in
 *  `SearchOptions.matchMode`; providers that don't know the id should
 *  fall back to their default. */
export interface MatchMode {
  /** Stable identifier passed through `SearchOptions.matchMode`. */
  id: string;
  /** Short label shown on the toggle (1–6 chars). */
  label: string;
  /** Tooltip / aria description. */
  description: string;
  /** Optional icon shown next to the label. */
  icon?: LucideIcon;
}

/** A provider-declared sort key (e.g. relevance vs recent). */
export interface SortKey {
  id: string;
  label: string;
  description: string;
  icon?: LucideIcon;
}

/** A provider-declared time bound. `sinceSecondsAgo: null` = "no lower
 *  bound" (i.e. all time). When the user picks this, Spotlight resolves
 *  it to an absolute Unix timestamp and passes it as `SearchOptions.since`. */
export interface TimeRange {
  id: string;
  label: string;
  description: string;
  /** How far back (in seconds) the lower bound should be. `null` = unbounded. */
  sinceSecondsAgo: number | null;
}

export interface SearchOptions {
  signal: AbortSignal;
  /** How many results the provider should return. Spotlight bumps this
   *  via the "load more" affordance when total > shown. */
  limit: number;
  /** Active match mode (a `MatchMode.id` from one of the provider's
   *  `matchModes`). Providers that don't recognize the id should pick
   *  their default. */
  matchMode?: string;
  /** Active sort key (a `SortKey.id`). Same fallback semantics as
   *  `matchMode`. */
  sortBy?: string;
  /** Absolute lower-bound timestamp in Unix seconds. Spotlight resolves
   *  the user-facing TimeRange.sinceSecondsAgo to this absolute value
   *  before invoking the provider — providers don't compute "now minus
   *  delta" so all of them stay in sync with the same clock. */
  since?: number;
}

/** What a provider returns from a single `search()` call. `results` is
 *  the rendered slice (capped at `SearchOptions.limit`). `totalCount` is
 *  the unbounded total — the number of matches that exist regardless of
 *  limit — so the UI can render "showing N of M" and offer Load More.
 *  Optional because not every provider can know its true total cheaply. */
export interface SearchProviderResult {
  results: SearchResult[];
  totalCount?: number;
}

export interface SearchProvider {
  /** Stable identifier. Never rename. */
  id: string;
  /** Header shown above this provider's results in the dropdown. */
  label: string;
  /** Icon shown at the row left. */
  icon: LucideIcon;
  /**
   * Run a search. Must respect `signal` — the dropdown aborts the previous
   * request on every keystroke. Return shape is `SearchProviderResult` so
   * providers can expose the unbounded `totalCount` for "showing N of M"
   * disclosure. Providers that can't compute totals cheaply may omit it.
   */
  search(query: string, opts: SearchOptions): Promise<SearchProviderResult>;
  /**
   * Optional pre-filter. Return false to skip this provider for a given
   * query (e.g. "?" prefix → tasks-only). Defaults to "always match".
   */
  match?(query: string): boolean;
  /** Supports useful suggestions before typing (e.g. recent sessions). */
  searchEmpty?: boolean;
  /** Match modes this provider honors. Omit / empty → no mode picker for
   *  this provider's section. */
  matchModes?: MatchMode[];
  /** Sort keys this provider honors. Omit / empty → no sort picker. */
  sortKeys?: SortKey[];
  /** Time ranges this provider honors. Omit / empty → no time picker. */
  timeRanges?: TimeRange[];
}
