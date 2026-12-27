"use client";

import clsx from "clsx";
import { useState } from "react";
import { Globe, Lock, Plus, Tag, X } from "lucide-react";
import type { BotTag } from "@/app/tools/api";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import {
  overCapDetail,
  type BotSkillSummary,
  type BotSkillsView,
  type BotsSkillOverview,
  type OverCapDetail,
  type SkillAssignment,
  type SkillCatalogEntry,
  type SkillMode,
} from "@/app/tools/skills/api";
import {
  botCountLabel,
  budgetLabel,
  harnessCaveats,
  isNearCap,
  modeLabel,
  rowState,
  skipReasonLabel,
  budgetSegments,
} from "@/app/tools/skills/model";
import { BudgetMeter, CaveatChips, ModeControl, ModeLegend, OverCapNotice } from "@/app/tools/skills/SkillControls";
import { useSkillWritePending, type useSkillWrites } from "@/app/tools/skills/useSkills";
import type { BotLook } from "./SkillList";
import { PaneMessage, errorText } from "./PaneMessage";
import { Notice } from "@/lib/ui/Notice";

type Writes = ReturnType<typeof useSkillWrites>;

/** Where a refused write's notice shows: the tag-rule block or one bot's row. */
type Failure = { at: string; overCap: OverCapDetail | null; message: string };

const SECTION = "text-caption font-medium uppercase tracking-[0.12em] text-white/40";
const LINK = "text-sky-300 underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70";

export function SkillAssignments({
  skill,
  readOnly = false,
  overview,
  views,
  assignments,
  tags,
  tagsProblem,
  writes,
  lookOf,
  onWriteStateChange,
}: {
  skill: SkillCatalogEntry;
  /** Each mode in words, for someone who isn't an admin. */
  readOnly?: boolean;
  overview: BotsSkillOverview;
  /** Loaded effective views. An unlocked bot missing here failed to load. */
  views: Map<string, BotSkillsView>;
  assignments: SkillAssignment[];
  tags: BotTag[];
  /** Why the role-tag list can't be offered (loading or failed), or null. */
  tagsProblem: string | null;
  writes: Writes;
  lookOf: (slug: string) => BotLook;
  /** Keep the dialog/result owner alive across history changes during a save. */
  onWriteStateChange?: (state: { busy: boolean; failed: boolean }) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  // Local busy covers this pane; the shared flag covers writes for this skill
  // started elsewhere (the list row), so the two can never race.
  const elsewhere = useSkillWritePending(skill.ref);
  const locked = busy !== null || elsewhere;
  const [failure, setFailure] = useState<Failure | null>(null);
  const [picking, setPicking] = useState(false);

  const nameOf = (slug: string) => lookOf(slug).bot?.name ?? slug;
  const tagName = (slug: string) => tags.find((tag) => tag.slug === slug)?.name ?? slug;
  const tagRules = assignments.filter((row) => row.scope_type === "tag" && row.skill_ref === skill.ref);
  const unlocked = overview.bots
    .filter((bot): bot is BotSkillSummary => !bot.locked)
    .sort((a, b) => nameOf(a.slug).localeCompare(nameOf(b.slug)));
  const lockedCount = overview.bots.length - unlocked.length;
  const botsWithTag = (slug: string) =>
    botCountLabel(unlocked.filter((bot) => views.get(bot.slug)?.tags.includes(slug)).length);
  const addable = tags.filter((tag) => tag.kind === "role" && !tagRules.some((rule) => rule.scope_id === tag.slug));

  const run = async (key: string, action: () => Promise<unknown>) => {
    setBusy(key);
    setFailure(null);
    onWriteStateChange?.({ busy: true, failed: false });
    let failed = false;
    try {
      await action();
    } catch (error) {
      failed = true;
      setFailure({ at: key, overCap: overCapDetail(error), message: errorText(error) });
    } finally {
      setBusy(null);
      onWriteStateChange?.({ busy: false, failed });
    }
  };

  const setTagMode = (rule: SkillAssignment, mode: SkillMode) =>
    run("tags", () => writes.put.mutateAsync({
      scope_type: "tag", scope_id: rule.scope_id, skill_ref: skill.ref, mode, position: rule.position,
    }));
  const addTagRule = (slug: string) => {
    setPicking(false);
    return run("tags", () => writes.put.mutateAsync({ scope_type: "tag", scope_id: slug, skill_ref: skill.ref, mode: "inject" }));
  };
  const removeTagRule = (slug: string) =>
    run("tags", () => writes.remove.mutateAsync({ scope_type: "tag", scope_id: slug, skill_ref: skill.ref }));
  const setGlobalMode = (mode: SkillMode) =>
    run("global", () => writes.setGlobal.mutateAsync({ ref: skill.ref, mode }));

  const failureAt = (key: string) =>
    failure?.at === key ? (
      failure.overCap
        ? <OverCapNotice detail={failure.overCap} nameOf={nameOf} />
        : <Notice tone="error" size="sm">Not saved: {failure.message}</Notice>
    ) : null;

  return (
    <div className="space-y-4 px-3 py-3">
      {!readOnly && <p className="text-caption text-white/45">Changes apply to each bot at its next /new.</p>}

      <section aria-labelledby="skill-all-bots" className="space-y-2">
        <h3 id="skill-all-bots" className={SECTION}>All bots</h3>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.05] px-2 py-1 text-label text-white/85">
            <Globe className="h-3 w-3 text-white/50" aria-hidden />Every bot
          </span>
          <span className="text-caption text-white/45">
            {skill.global_mode ? `${modeLabel(skill.global_mode)} unless a tag or bot says otherwise` : "No rule · on by default"}
          </span>
          {readOnly ? <ModeWord mode={skill.global_mode ?? "enable"} /> : <span className="ml-auto flex items-center gap-1">
            <ModeControl
              value={skill.global_mode ?? "enable"}
              disabled={locked}
              label={`${skill.ref} for all bots`}
              onChange={(mode) => void setGlobalMode(mode)}
            />
            {skill.global_mode && (
              <button
                type="button"
                disabled={locked}
                onClick={() => void setGlobalMode("enable")}
                className={clsx(LINK, "min-h-8 px-1 text-caption disabled:opacity-40 pointer-coarse:min-h-11")}
              >
                Reset
              </button>
            )}
          </span>}
        </div>
        {failureAt("global")}
      </section>

      <section aria-labelledby="skill-tag-rules" className="space-y-2">
        <h3 id="skill-tag-rules" className={SECTION}>Tag rules</h3>
        {!overview.tags_available && (
          <PaneMessage tone="error">Tags are unavailable, so tag rules can't be read or changed right now.</PaneMessage>
        )}
        {overview.tags_available && tagRules.length === 0 && (
          <p className="text-label text-white/50">No tag rule. Every bot follows the all-bots setting unless its own setting says otherwise.</p>
        )}
        <ul className="space-y-1.5">
          {tagRules.map((rule) => (
            <li key={rule.scope_id} className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.05] px-2 py-1 text-label text-white/85">
                <Tag className="h-3 w-3 text-white/50" aria-hidden />{tagName(rule.scope_id)}
              </span>
              <span className="text-caption text-white/45">{botsWithTag(rule.scope_id)}</span>
              {readOnly ? <ModeWord mode={rule.mode} /> : <span className="ml-auto flex items-center gap-1">
                <ModeControl
                  value={rule.mode}
                  allowOn={false}
                  disabled={locked || !overview.tags_available}
                  label={`${skill.ref} for tag ${rule.scope_id}`}
                  onChange={(mode) => void setTagMode(rule, mode)}
                />
                <button
                  type="button"
                  aria-label={`Remove the ${rule.scope_id} rule`}
                  disabled={locked || !overview.tags_available}
                  onClick={() => void removeTagRule(rule.scope_id)}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-white/45 transition-colors hover:bg-white/[0.06] hover:text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:w-11"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>}
            </li>
          ))}
        </ul>
        {overview.tags_available && (
          <div className="space-y-1.5">
            {picking ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {tagsProblem ? (
                  <span role={tagsProblem.startsWith("Loading") ? undefined : "alert"} className="text-caption text-white/55">{tagsProblem}</span>
                ) : addable.length === 0 && <span className="text-caption text-white/45">Every role tag already has a rule.</span>}
                {addable.map((tag) => (
                  <button
                    key={tag.slug}
                    type="button"
                    disabled={locked}
                    onClick={() => void addTagRule(tag.slug)}
                    className="min-h-8 rounded-md border border-white/10 bg-white/[0.04] px-2 text-caption text-white/80 transition-colors hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 pointer-coarse:min-h-11"
                  >
                    {tag.name}
                  </button>
                ))}
                <button type="button" onClick={() => setPicking(false)} className="min-h-8 px-2 text-caption text-white/50 hover:text-white/80 pointer-coarse:min-h-11">
                  Cancel
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {!readOnly && <button
                  type="button"
                  disabled={locked}
                  onClick={() => setPicking(true)}
                  className="inline-flex min-h-8 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-caption text-white/80 transition-colors hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:opacity-40 pointer-coarse:min-h-11"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden />Add tag rule
                </button>}
                <span className="text-caption text-white/40">A bot's own setting beats its tags, and tags beat all bots. Across tags, Off beats Injected.</span>
              </div>
            )}
          </div>
        )}
        {failureAt("tags")}
      </section>

      <section aria-labelledby="skill-bots" className="space-y-1">
        <h3 id="skill-bots" className={SECTION}>Bots · effective mode</h3>
        {unlocked.length === 0 && <p className="text-label text-white/50">No bots.</p>}
        <ul className="divide-y divide-white/[0.05]">
          {unlocked.map((bot) => (
            <BotRow
              key={bot.slug}
              readOnly={readOnly}
              bot={bot}
              view={views.get(bot.slug)}
              skill={skill}
              tagRules={tagRules}
              look={lookOf(bot.slug)}
              busy={locked}
              caps={overview.caps}
              onMode={(mode, position) =>
                void run(bot.slug, () => writes.put.mutateAsync({ scope_type: "bot", scope_id: bot.slug, skill_ref: skill.ref, mode, position }))}
              onClear={() =>
                void run(bot.slug, () => writes.remove.mutateAsync({ scope_type: "bot", scope_id: bot.slug, skill_ref: skill.ref }))}
              failure={failureAt(bot.slug)}
            />
          ))}
        </ul>
        {lockedCount > 0 && (
          <div className="flex items-start gap-2.5 py-2.5 text-white/45">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/10">
              <Lock className="h-3.5 w-3.5" aria-hidden />
            </span>
            <div>
              <p className="text-label text-white/60">{lockedCount} protected {lockedCount === 1 ? "bot" : "bots"}</p>
              <p className="text-caption">Tag rules never apply · can't be assigned</p>
            </div>
          </div>
        )}
      </section>

      <ModeLegend />
    </div>
  );
}

function ModeWord({ mode }: { mode: SkillMode }) {
  return <span className="ml-auto text-label text-white/80">{modeLabel(mode)}</span>;
}

function BotRow({
  readOnly,
  bot,
  view,
  skill,
  tagRules,
  look,
  busy,
  caps,
  onMode,
  onClear,
  failure,
}: {
  readOnly: boolean;
  bot: BotSkillSummary;
  view: BotSkillsView | undefined;
  skill: SkillCatalogEntry;
  tagRules: SkillAssignment[];
  look: BotLook;
  busy: boolean;
  caps: BotsSkillOverview["caps"];
  onMode: (mode: SkillMode, position: number) => void;
  onClear: () => void;
  failure: React.ReactNode;
}) {
  const name = look.bot?.name ?? bot.slug;
  // No view means it failed to load: the mode is unknown, so don't show one.
  const editable = bot.supported && !bot.bundle && !!view;
  const unknown = bot.supported && !bot.bundle && !view;
  const entry = view?.entries.find((candidate) => candidate.ref === skill.ref);
  const state = rowState(entry, view?.tags ?? [], tagRules, skill.global_mode);
  const caveats = view ? harnessCaveats(view.capabilities, state.mode) : [];
  const reason = skipReasonLabel(entry?.reason ?? null);
  const near = isNearCap(bot.injected_tokens, caps.total);

  return (
    <li className="space-y-1.5 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <BotAvatar
          avatar={look.bot?.avatar ?? bot.slug.slice(0, 1).toUpperCase()}
          avatarRender={look.bot?.avatar_render}
          palette={look.palette}
          size="inline"
          variant="rail"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium text-white/88">{name}</span>
          {editable && (
            <span className="block font-mono text-caption text-white/40">{budgetLabel(bot.injected_tokens, caps.total)}</span>
          )}
        </span>
        {editable && readOnly ? <ModeWord mode={state.mode} /> : editable ? (
          <ModeControl
            value={state.mode}
            disabled={busy}
            label={`${skill.ref} for ${name}`}
            onChange={(mode) => onMode(mode, entry?.origin === "bot" ? entry.position : 0)}
          />
        ) : unknown ? (
          <span role="alert" className="text-caption text-amber-200/80">Couldn't load · mode unknown</span>
        ) : bot.bundle ? (
          <span className="text-caption text-white/45">Bundle bot · skills come from its bundle</span>
        ) : null}
      </div>
      {editable && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-10 text-caption text-white/45">
          {state.kind === "inherited" && (
            <span className="inline-flex items-center gap-1"><Tag className="h-3 w-3" aria-hidden />inherited from tag {state.tag}</span>
          )}
          {state.kind === "global" && (
            <span className="inline-flex items-center gap-1"><Globe className="h-3 w-3" aria-hidden />{modeLabel(state.mode)} · all bots rule</span>
          )}
          {state.kind === "unassigned" && <span>On by default · no rule</span>}
          {state.kind === "override" && (
            <>
              <span className="rounded border border-amber-400/30 bg-amber-400/10 px-1 text-caption text-amber-200/90">override</span>
              <span>{state.tagRuleExists ? "bot setting, beats its tags" : skill.global_mode ? "bot setting, beats all bots" : "bot setting, no rule"}</span>
              {!readOnly && <button
                type="button"
                disabled={busy}
                onClick={onClear}
                className={clsx(LINK, "min-h-7 disabled:opacity-40 pointer-coarse:min-h-11")}
              >
                {state.clearLabel}
              </button>}
            </>
          )}
          {reason && <span className="text-amber-200/80">· {reason}</span>}
        </p>
      )}
      <CaveatChips caveats={caveats} className="pl-10" />
      {editable && near && view && (
        <div className="pl-10">
          <BudgetMeter segments={budgetSegments(view.entries)} used={bot.injected_tokens} cap={caps.total} showLegend={false} />
        </div>
      )}
      {failure && <div className="pl-10">{failure}</div>}
    </li>
  );
}
