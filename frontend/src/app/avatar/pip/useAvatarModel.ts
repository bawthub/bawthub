"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Live2DModelConfig } from "./Live2DCanvas";

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} ${res.status}`);
  return res.json() as Promise<T>;
}

/**
 * Shared source of truth for Live2D models + per-bot assignments (TASK-459).
 * Used by both the floating PIP (AvatarPip) and the voice-page hero avatar
 * (VoiceAvatar) so the model list, assignments, and config resolution live in
 * one place instead of being duplicated per consumer.
 */
export function useAvatarModel(botSlug: string | null | undefined, enabled = true) {
  const { data: models } = useQuery({
    queryKey: ["live2d-models"],
    queryFn: () => fetchJson<Live2DModelConfig[]>("/api/avatar/live2d-models"),
    enabled,
    staleTime: 5 * 60_000,
  });
  const { data: assignments } = useQuery({
    queryKey: ["live2d-assignments"],
    queryFn: () => fetchJson<Record<string, string>>("/api/avatar/live2d-assignments"),
    enabled,
    staleTime: 60_000,
  });

  const assignedPath = botSlug && assignments ? assignments[botSlug] : undefined;
  const config: Live2DModelConfig | undefined = useMemo(() => {
    if (!assignedPath || !models) return undefined;
    return models.find((m) => m.path === assignedPath);
  }, [assignedPath, models]);

  return { models, assignments, assignedPath, config };
}
