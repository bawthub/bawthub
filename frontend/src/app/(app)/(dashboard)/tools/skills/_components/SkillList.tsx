"use client";

import clsx from "clsx";
import { FileText } from "lucide-react";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { useState } from "react";
import { overCapDetail, type SkillCatalogEntry, type SkillMode } from "@/app/tools/skills/api";
import {
  emptyUsageLabel,
  matchesFilter,
  modeLabel,
  type BotsRead,
  type SkillFilter,
  type SkillUsage,
} from "@/app/tools/skills/model";
import { ModeControl } from "@/app/tools/skills/SkillControls";
import { useSkillWritePending } from "@/app/tools/skills/useSkills";
import { errorText } from "./PaneMessage";
import type { BotColorPalette } from "@/lib/botColorUtils";
import type { BotRecord } from "@/lib/useBots";
import { formatTokens } from "@/lib/format";

const MAX_FACES = 5;

export interface BotLook {
  bot: BotRecord | undefined;
  palette: BotColorPalette | null;
}

export function SkillList({
  skills,
  usage,
  filter,
  sort,
  selected,
  onSelect,
  lookOf,
  botsRead,
  onGlobalMode,
}: {
  /** Set a skill's all-bots rule; rejects on a failed save. Left out for someone who can't: the row says the rule in words. */
  onGlobalMode?: (ref: string, mode: SkillMode) => Promise<unknown>;
  skills: SkillCatalogEntry[];
  usage: Map<string, SkillUsage>;
  /** Until the bots are read, "no exceptions" is unknown. */
  botsRead: BotsRead;
  filter: SkillFilter;
  sort: "name" | "size";
  selected: string | null;
  onSelect: (ref: string) => void;
  lookOf: (slug: string) => BotLook;
}) {
  const filtered = skills.filter((skill) => filter === "all" || (botsRead === "ready" && matchesFilter(usage.get(skill.ref), filter)));
  // Size = token estimate, largest first; skills without an estimate go last.
  const shown = sort === "size"
    ? [...filtered].sort((a, b) => (b.token_estimate ?? -1) - (a.token_estimate ?? -1))
    : filtered;

  return (
    <div className="flex min-h-0 flex-col">
      {shown.length === 0 ? (
        <p className="px-4 py-3 text-body text-white/50">
          {skills.length === 0 ? "No skills match your search." : botsRead !== "ready" ? emptyUsageLabel(botsRead) : "No skills in this filter."}
        </p>
      ) : (
        // Phones: pb-20 leaves room for the floating scroll button below the last row.
        <ul className="min-h-0 space-y-0.5 px-1.5 pb-20 sm:pb-2">
          {shown.map((skill) => {
            const use = usage.get(skill.ref);
            const faces = [...(use?.injected ?? []), ...(use?.disabled ?? [])];
            const active = skill.ref === selected;
            return (
              <li key={skill.ref} className="relative flex flex-col">
                <button
                  type="button"
                  aria-current={active ? "true" : undefined}
                  onClick={() => onSelect(skill.ref)}
                  className={clsx(
                    "w-full space-y-1 rounded-lg border px-2.5 py-2 text-left transition-[colors,opacity]",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70",
                    active ? "bg-white/[0.07]" : "hover:bg-white/[0.04]",
                    // Scan cues for the all-bots rule: off rows dim, injected rows get an amber edge.
                    skill.global_mode === "disable" && "opacity-45 hover:opacity-80",
                    skill.global_mode === "inject" ? "border-amber-400/40" : "border-transparent",
                  )}
                >
                  <span className="flex items-baseline gap-2 sm:pr-[10.5rem]">
                    <span className="min-w-0 flex-1 truncate text-body font-medium text-white/90">{skill.name}</span>
                    {skill.token_estimate != null && (
                      <span className="shrink-0 font-mono text-caption text-white/40">≈{formatTokens(skill.token_estimate)}</span>
                    )}
                  </span>
                  {skill.description && (
                    <span className="line-clamp-2 block text-label leading-snug text-white/55">{skill.description}</span>
                  )}
                  <span className="flex items-center gap-2 text-caption text-white/45">
                    {faces.length > 0 && (
                      <span className="flex -space-x-1">
                        {faces.slice(0, MAX_FACES).map((slug) => {
                          const look = lookOf(slug);
                          return (
                            <BotAvatar
                              key={slug}
                              avatar={look.bot?.avatar ?? slug.slice(0, 1).toUpperCase()}
                              avatarRender={look.bot?.avatar_render}
                              palette={look.palette}
                              size="sm"
                              variant="rail"
                            />
                          );
                        })}
                      </span>
                    )}
                    {(use?.injected.length ?? 0) > 0 && (
                      <span className="flex items-center gap-1"><span aria-hidden className="h-1.5 w-1.5 rounded-full bg-amber-400" />{use?.injected.length} injected</span>
                    )}
                    {(use?.disabled.length ?? 0) > 0 && (
                      <span className="flex items-center gap-1"><span aria-hidden className="h-1.5 w-1.5 rounded-full bg-white/40" />{use?.disabled.length} off</span>
                    )}
                    {faces.length === 0 && <span>{emptyUsageLabel(botsRead)}</span>}
                    <span className="ml-auto flex items-center gap-1"><FileText className="h-3 w-3" aria-hidden />{skill.file_count}</span>
                  </span>
                  {!onGlobalMode && <span className="block text-caption text-white/55 sm:absolute sm:right-2.5 sm:top-2">All bots: {modeLabel(skill.global_mode ?? "enable")}</span>}
                </button>
                {onGlobalMode && <AllBotsControl skill={skill} onGlobalMode={onGlobalMode} />}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** The skill's all-bots rule, right on its list row; the same write as the detail pane. */
function AllBotsControl({
  skill,
  onGlobalMode,
}: {
  skill: SkillCatalogEntry;
  onGlobalMode: (ref: string, mode: SkillMode) => Promise<unknown>;
}) {
  const busy = useSkillWritePending(skill.ref);
  const [error, setError] = useState<string | null>(null);
  const set = async (mode: SkillMode) => {
    setError(null);
    try {
      await onGlobalMode(skill.ref, mode);
    } catch (failure) {
      setError(overCapDetail(failure)?.message ?? errorText(failure));
    }
  };
  return (
    // Phones: its own line under the row (tap-size buttons don't fit beside the name).
    // Wider: top-right of the row, beside the skill name.
    <div className="space-y-1 px-2.5 pb-2 sm:absolute sm:right-1 sm:top-1 sm:p-0">
      <div className="flex items-center gap-1.5 sm:justify-end">
        <span className="sr-only">All bots</span>
        <ModeControl
          value={skill.global_mode ?? "enable"}
          disabled={busy}
          label={`${skill.ref} for all bots`}
          onChange={(mode) => void set(mode)}
        />
        {skill.global_mode && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void set("enable")}
            className="min-h-8 px-1 text-caption text-sky-300 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:opacity-40 pointer-coarse:min-h-11"
          >
            Reset
          </button>
        )}
      </div>
      {error && <p role="alert" className="text-caption text-rose-200/90">Not saved: {error}</p>}
    </div>
  );
}
