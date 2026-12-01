"use client";

import { type Mutation, useMutation, useMutationState, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import {
  GLOBAL_SCOPE_ID,
  skillsApi,
  skillSourcesApi,
  type NewSkillSource,
  type SkillCatalogEntry,
  type BotSkillSummary,
  type BotSkillsView,
  type ScopeType,
  type SkillMode,
} from "./api";

/** Every skills query lives under this prefix so one write refreshes them all. */
export const SKILLS_QUERY_KEY = ["skills"] as const;

const STALE = 15_000;

export function useSkillCatalog() {
  return useQuery({ queryKey: [...SKILLS_QUERY_KEY, "catalog"], queryFn: skillsApi.catalog, staleTime: STALE });
}

export function useSkillAssignments() {
  return useQuery({
    queryKey: [...SKILLS_QUERY_KEY, "assignments"],
    queryFn: () => skillsApi.assignments(),
    staleTime: STALE,
  });
}

export function useSkillTree(ref: string | null) {
  return useQuery({
    queryKey: [...SKILLS_QUERY_KEY, "tree", ref],
    queryFn: () => skillsApi.tree(ref as string),
    enabled: !!ref,
    staleTime: STALE,
  });
}

export function useSkillFile(ref: string | null, path: string | null) {
  return useQuery({
    queryKey: [...SKILLS_QUERY_KEY, "file", ref, path],
    queryFn: () => skillsApi.file(ref as string, path as string),
    enabled: !!ref && !!path,
    staleTime: STALE,
    retry: false,
  });
}

export function useBotsSkillOverview() {
  return useQuery({ queryKey: [...SKILLS_QUERY_KEY, "bots"], queryFn: skillsApi.bots, staleTime: STALE });
}

export function useBotSkills(slug: string | null) {
  return useQuery({
    queryKey: [...SKILLS_QUERY_KEY, "bot", slug],
    queryFn: () => skillsApi.bot(slug as string),
    enabled: !!slug,
    staleTime: STALE,
  });
}

/**
 * Every unlocked bot's effective view. Per-skill rows read `origin` and
 * `mode` straight from these, so no precedence rule is repeated client-side.
 */
export function useAllBotSkills(bots: readonly BotSkillSummary[]) {
  const results = useQueries({
    queries: bots.map((bot) => ({
      queryKey: [...SKILLS_QUERY_KEY, "bot", bot.slug],
      queryFn: () => skillsApi.bot(bot.slug),
      staleTime: STALE,
    })),
  });
  const views = useMemo(
    () => results.map((result) => result.data).filter((view): view is BotSkillsView => !!view),
    [results],
  );
  // Bots whose view failed. Their state is unknown, never "off".
  const failed = useMemo(
    () => new Set(bots.filter((_, index) => results[index]?.error && !results[index]?.data).map((bot) => bot.slug)),
    [bots, results],
  );
  return {
    views,
    failed,
    isLoading: results.some((result) => result.isLoading),
    error: results.find((result) => result.error)?.error ?? null,
  };
}

/** Every skills write carries this key, so pending state is read from one place. */
export const SKILL_WRITE_KEY = [...SKILLS_QUERY_KEY, "write"] as const;
export const PENDING_SKILL_WRITES = { mutationKey: SKILL_WRITE_KEY, status: "pending" } as const;

/** The skill a write touches: setGlobal passes `ref`, put/remove pass `skill_ref`. */
export function skillWriteRef(mutation: Mutation): string | null {
  const vars = mutation.state.variables as { ref?: string; skill_ref?: string } | undefined;
  return vars?.ref ?? vars?.skill_ref ?? null;
}

/**
 * True while any skills write is in flight, or one for `ref` when given. All
 * controls read this one source, so two surfaces can't race writes for a skill
 * and a dialog can't close over a save whose failure it would have to show.
 */
export function useSkillWritePending(ref?: string): boolean {
  const pending = useMutationState({ filters: PENDING_SKILL_WRITES, select: skillWriteRef });
  return ref === undefined ? pending.length > 0 : pending.includes(ref);
}

/** The writes. Each refreshes every skills query; errors stay with the caller. */
export function useSkillWrites(actor: string | null) {
  const queryClient = useQueryClient();
  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: SKILLS_QUERY_KEY }),
    [queryClient],
  );
  const put = useMutation({
    mutationKey: SKILL_WRITE_KEY,
    mutationFn: (row: { scope_type: ScopeType; scope_id: string; skill_ref: string; mode: SkillMode; position?: number }) =>
      skillsApi.putAssignment({ position: 0, ...row, updated_by: actor }),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationKey: SKILL_WRITE_KEY,
    mutationFn: (row: { scope_type: ScopeType; scope_id: string; skill_ref: string }) =>
      skillsApi.deleteAssignment(row.scope_type, row.scope_id, row.skill_ref),
    onSettled: refresh,
  });
  // The all-bots rule, shared by the list row and the detail pane. On is the
  // default, so choosing it clears the rule rather than storing an On row. The
  // catalog's global_mode flips at once and rolls back on error; per-bot effects
  // (and the Disabled count) come from the refreshed effective views, so no
  // precedence rule is repeated here.
  const catalogKey = [...SKILLS_QUERY_KEY, "catalog"];
  const setGlobal = useMutation({
    mutationKey: SKILL_WRITE_KEY,
    mutationFn: ({ ref, mode }: { ref: string; mode: SkillMode }) =>
      mode === "enable"
        ? skillsApi.deleteAssignment("global", GLOBAL_SCOPE_ID, ref)
        : skillsApi.putAssignment({ scope_type: "global", scope_id: GLOBAL_SCOPE_ID, skill_ref: ref, mode, position: 0, updated_by: actor }),
    onMutate: async ({ ref, mode }) => {
      await queryClient.cancelQueries({ queryKey: catalogKey });
      const previous = queryClient.getQueryData<SkillCatalogEntry[]>(catalogKey);
      queryClient.setQueryData<SkillCatalogEntry[]>(catalogKey, (rows) =>
        rows?.map((row) => (row.ref === ref ? { ...row, global_mode: mode === "enable" ? null : mode } : row)),
      );
      return { previous };
    },
    onError: (_error, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(catalogKey, context.previous);
    },
    onSettled: refresh,
  });
  return { put, remove, setGlobal };
}

/** Skill sources; every source write refreshes the whole skills cache (catalog included). */
export function useSkillSources() {
  return useQuery({ queryKey: [...SKILLS_QUERY_KEY, "sources"], queryFn: skillSourcesApi.list, staleTime: STALE });
}

export function useSkillSourceWrites() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: SKILLS_QUERY_KEY });
  return {
    add: useMutation({ mutationFn: (source: NewSkillSource) => skillSourcesApi.add(source), onSettled: refresh }),
    check: useMutation({ mutationFn: skillSourcesApi.check, onSettled: refresh }),
    update: useMutation({ mutationFn: ({ id, revision }: { id: string; revision: string }) => skillSourcesApi.update(id, revision), onSettled: refresh }),
    rollback: useMutation({ mutationFn: skillSourcesApi.rollback, onSettled: refresh }),
    remove: useMutation({ mutationFn: skillSourcesApi.remove, onSettled: refresh }),
  };
}
