"use client";

/**
 * Spotlight provider registry.
 *
 * Order here is the order shown in the dropdown. Append new providers at
 * the bottom unless an explicit reordering is requested.
 *
 * Adding a provider:
 *   1. Implement `SearchProvider` in `./<name>Provider.ts`.
 *   2. Add it to the array below.
 *   3. Done. The dropdown picks it up automatically.
 */

import type { SearchProvider } from "../SearchProvider";
import { TasksProvider } from "./TasksProvider";
import { ProjectsProvider } from "./ProjectsProvider";

/** Static providers. Context-bound ones (locations, sessions, messages) are
 *  created in Spotlight so their identity tracks the user and bot catalog;
 *  messages renders after these. */
export const SEARCH_PROVIDERS: readonly SearchProvider[] = [
  // Entity matches first — searching "TASK-240" should surface the task, not
  // bury it under chat-log mentions. Higher-signal, exact-ish matches (tasks,
  // projects) rank above free-text message hits.
  TasksProvider,
  ProjectsProvider,
  // Future:
  //   PagesProvider     — tools / admin pages by title + keywords
  //   MemoriesProvider  — cross-bot semantic memory search
];
