"use client";

import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { Globe, Plus, Search, Tag, X } from "lucide-react";
import {
  overCapDetail,
  type BotSkillsView,
  type OverCapDetail,
  type ResolvedSkill,
  type SkillCatalogEntry,
  type SkillMode,
} from "@/app/tools/skills/api";
import {
  addableSkills,
  BOT_SKILLS_ANCHOR,
  budgetSegments,
  GLOBAL_ORIGIN,
  harnessCaveats,
  harnessSummary,
  modeLabel,
  originLabel,
  skipReasonLabel,
} from "@/app/tools/skills/model";
import { BudgetMeter, CaveatChips, ModeControl, OverCapNotice } from "@/app/tools/skills/SkillControls";
import { useBotSkills, useSkillCatalog, useSkillWrites } from "@/app/tools/skills/useSkills";
import Link from "@/lib/AppLink";
import { useBots } from "@/lib/useBots";
import { ContextFold } from "../../settings/context/_components/ContextSection";
import { errorText } from "../../skills/_components/PaneMessage";
import RetryButton from "../../../tasks/_components/RetryButton";
import { formatTokens } from "@/lib/format";
import { Notice } from "@/lib/ui/Notice";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { useIsAdmin } from "@/lib/useIsAdmin";

type Failure = { overCap: OverCapDetail | null; message: string };

/** What a newly added row starts as: turning a skill off is the main use. */
const NEW_ROW_MODE: SkillMode = "disable";

/**
 * A bot's skills in the bot editor (TASK-1309). Every skill is on by default;
 * this lists only the bot's own exception rows, added one at a time, plus the
 * tag and all-bots rules that reach it (read-only here). Writes save
 * immediately (not part of the page's Save) and reach the bot at its next /new.
 * Every mode and origin shown comes from llm-bawt's effective view.
 */
export function BotSkillsSection({ slug, actor, number }: { slug: string; actor: string | null; number: number }) {
  const view = useBotSkills(slug);
  const catalog = useSkillCatalog();
  const readOnly = !useIsAdmin();
  const writes = useSkillWrites(actor);
  const sectionRef = useRef<HTMLDetailsElement>(null);
  const loaded = !!view.data;

  useEffect(() => {
    if (loaded && sectionRef.current && window.location.hash === `#${BOT_SKILLS_ANCHOR}`) {
      sectionRef.current.open = true;
      sectionRef.current.scrollIntoView({ block: "start" });
    }
  }, [loaded, slug]);

  return (
    <ContextFold ref={sectionRef} id={BOT_SKILLS_ANCHOR} number={number} title="Skills"
      end={view.error || catalog.error ? <span className="text-red-300">Unavailable</span> : null}>
      <div className="space-y-2.5 px-[var(--pad)] py-3">
        {/* The catalog names the rows and feeds the Add skill picker. */}
        {view.isLoading || catalog.isLoading ? (
          <p className="text-caption text-white/40">Loading skills…</p>
        ) : view.error || catalog.error ? (
          <Notice tone="error" size="sm" action={<RetryButton label="Retry loading skills" retrying={view.isFetching || catalog.isFetching}
            onRetry={() => { for (const query of [view, catalog]) if (query.error) void query.refetch(); }} />}>
            {view.error ? "Skills unavailable" : "Skill catalog unavailable"}: {errorText(view.error ?? catalog.error)}
          </Notice>
        ) : view.data && catalog.data ? (
          <SkillsBody view={view.data} catalog={catalog.data} writes={writes} readOnly={readOnly} />
        ) : null}
        <Link href="/bots/skills" className="inline-flex min-h-11 items-center text-label text-cyan-200 underline-offset-2 hover:text-white hover:underline">
          Open catalog
        </Link>
      </div>
    </ContextFold>
  );
}

function SkillsBody({
  view,
  catalog,
  writes,
  readOnly,
}: {
  view: BotSkillsView;
  catalog: SkillCatalogEntry[];
  writes: ReturnType<typeof useSkillWrites>;
  readOnly: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const { bots } = useBots({ includeInactive: true });
  const nameOf = (slug: string) => bots.find((bot) => bot.slug === slug)?.name ?? slug;

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setFailure(null);
    try {
      await action();
    } catch (error) {
      setFailure({ overCap: overCapDetail(error), message: errorText(error) });
    } finally {
      setBusy(false);
    }
  };

  const caveats = harnessCaveats(view.capabilities);
  const failureNotice = failure ? (
    failure.overCap
      ? <OverCapNotice detail={failure.overCap} nameOf={nameOf} />
      : <p role="alert" className="text-caption text-red-300">Not saved: {failure.message}</p>
  ) : null;

  if (view.locked) {
    return <p className="text-caption text-white/50">This bot is protected. Skills are never assigned to it or applied.</p>;
  }
  if (!view.capabilities.supported) {
    return (
      <div className="space-y-1.5">
        <p className="text-caption text-white/55">{harnessSummary(view.capabilities)}</p>
        <CaveatChips caveats={caveats} />
      </div>
    );
  }
  if (view.bundle) {
    return (
      <div className="space-y-1.5">
        <p className="text-caption text-white/55">
          Skills come from bundle <span className="font-mono text-white/75">{view.bundle}</span>, not from this catalog.
        </p>
        {failureNotice}
      </div>
    );
  }
  const put = (ref: string, mode: SkillMode, position: number) =>
    void run(() => writes.put.mutateAsync({ scope_type: "bot", scope_id: view.slug, skill_ref: ref, mode, position }));
  return (
    <BotSkillRows
      view={view}
      catalog={catalog}
      busy={busy}
      readOnly={readOnly}
      caveats={caveats}
      failureNotice={failureNotice}
      onMode={put}
      onAdd={(ref) => put(ref, NEW_ROW_MODE, 0)}
      onRemove={(ref) => void run(() => writes.remove.mutateAsync({ scope_type: "bot", scope_id: view.slug, skill_ref: ref }))}
    />
  );
}

function BotSkillRows({
  view,
  catalog,
  busy,
  readOnly,
  caveats,
  failureNotice,
  onMode,
  onAdd,
  onRemove,
}: {
  view: BotSkillsView;
  catalog: SkillCatalogEntry[];
  busy: boolean;
  readOnly: boolean;
  caveats: ReturnType<typeof harnessCaveats>;
  failureNotice: React.ReactNode;
  onMode: (ref: string, mode: SkillMode, position: number) => void;
  onAdd: (ref: string) => void;
  onRemove: (ref: string) => void;
}) {
  const nameOf = useMemo(() => new Map(catalog.map((skill) => [skill.ref, skill.name])), [catalog]);
  const own = view.entries.filter((entry) => entry.origin === "bot");
  const inherited = view.entries.filter((entry) => entry.origin !== "bot");
  const used = view.injected_tokens ?? 0;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-caption text-white/55">{harnessSummary(view.capabilities)}</span>
      </div>
      <CaveatChips caveats={caveats} />
      {view.catalog_unreadable && (
        <Notice tone="warning" size="sm">
          Off settings not applied: the skill catalog can't be read, so this bot keeps every skill its harness finds.
        </Notice>
      )}
      <BudgetMeter segments={budgetSegments(view.entries)} used={used} cap={view.caps.total} perSkillCap={view.caps.per_skill} />
      {failureNotice}

      <div className="space-y-1">
        <p className="text-caption uppercase tracking-[0.12em] text-white/30">This bot</p>
        {own.length === 0 ? (
          <p className="text-caption text-white/50">
            {inherited.length === 0
              ? `All skills on (default).${readOnly ? "" : " Add a skill to turn it off or inject it."}`
              : `No bot-specific exceptions; the rules below apply.${readOnly ? "" : " Add a skill to override one."}`}
          </p>
        ) : (
          <ul className="divide-y divide-white/[0.05]">
            {own.map((entry) => (
              <OwnRow
                key={entry.ref}
                entry={entry}
                name={nameOf.get(entry.ref) ?? entry.ref}
                slug={view.slug}
                busy={busy}
                readOnly={readOnly}
                onMode={onMode}
                onRemove={onRemove}
              />
            ))}
          </ul>
        )}
        {!readOnly && <AddSkillPicker catalog={catalog} entries={view.entries} busy={busy} onAdd={onAdd} />}
      </div>

      {inherited.length > 0 && (
        <div className="space-y-1">
          <p className="text-caption uppercase tracking-[0.12em] text-white/30">From rules</p>
          {/* Desktop uses the space: the rule list flows into columns. */}
          <ul className="divide-y divide-white/[0.05] @[56rem]:grid @[56rem]:grid-cols-3 @[56rem]:gap-x-6 @[56rem]:divide-y-0">
            {inherited.map((entry) => (
              <InheritedRow key={entry.ref} entry={entry} name={nameOf.get(entry.ref) ?? entry.ref} />
            ))}
          </ul>
          {!readOnly && <p className="text-caption text-white/40">Add the skill above to override a rule for this bot only.</p>}
        </div>
      )}

      {!readOnly && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-2">
        <p className="text-caption text-white/45">Changes save now and apply at the bot's next /new.</p>
      </div>}
    </div>
  );
}

function SkillName({ refName, name, entry }: { refName: string; name: string; entry: ResolvedSkill }) {
  return (
    <Link href={`/bots/skills?skill=${encodeURIComponent(refName)}`} className="block truncate text-caption font-medium text-white/85 hover:text-white">
      {name}
      {entry.tokens != null && <span className="ml-1.5 font-mono text-caption font-normal text-white/40">≈{formatTokens(entry.tokens)}</span>}
    </Link>
  );
}

function OwnRow({
  entry,
  name,
  slug,
  busy,
  readOnly,
  onMode,
  onRemove,
}: {
  readOnly: boolean;
  entry: ResolvedSkill;
  name: string;
  slug: string;
  busy: boolean;
  onMode: (ref: string, mode: SkillMode, position: number) => void;
  onRemove: (ref: string) => void;
}) {
  const reason = skipReasonLabel(entry.reason);
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5">
      <span className="min-w-0 flex-1">
        <SkillName refName={entry.ref} name={name} entry={entry} />
        {reason && <span className="block text-caption text-amber-200/80">{reason}</span>}
      </span>
      {readOnly ? <span className="text-caption text-white/75">{modeLabel(entry.mode)}</span> : <><ModeControl
        value={entry.mode}
        disabled={busy}
        label={`${name} for ${slug}`}
        onChange={(mode) => onMode(entry.ref, mode, entry.position)}
      />
      <button
        type="button"
        aria-label={`Remove ${name}`}
        disabled={busy}
        onClick={() => onRemove(entry.ref)}
        className="flex h-7 w-7 items-center justify-center rounded-md text-white/45 transition-colors hover:bg-white/[0.06] hover:text-white/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:w-11"
      >
        <X className="h-3.5 w-3.5" />
      </button></>}
    </li>
  );
}

function InheritedRow({ entry, name }: { entry: ResolvedSkill; name: string }) {
  const reason = skipReasonLabel(entry.reason);
  const Icon = entry.origin === GLOBAL_ORIGIN ? Globe : Tag;
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5">
      <span className="min-w-0 flex-1">
        <SkillName refName={entry.ref} name={name} entry={entry} />
        <span className="flex flex-wrap items-center gap-x-1.5 text-caption text-white/40">
          <span className="inline-flex items-center gap-0.5">
            <Icon className="h-2.5 w-2.5" aria-hidden />
            {modeLabel(entry.mode)} · {originLabel(entry.origin)}
          </span>
          {reason && <span className="text-amber-200/80">· {reason}</span>}
        </span>
      </span>
    </li>
  );
}

function AddSkillPicker({
  catalog,
  entries,
  busy,
  onAdd,
}: {
  catalog: SkillCatalogEntry[];
  entries: ResolvedSkill[];
  busy: boolean;
  onAdd: (ref: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const options = addableSkills(catalog, entries, query);
  const close = () => {
    setOpen(false);
    setQuery("");
  };
  useOverlayEscape(open, close);

  if (!open) {
    return (
      <button
        type="button"
        disabled={busy}
        onClick={() => setOpen(true)}
        className="inline-flex min-h-7 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 text-caption text-white/80 transition-colors hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:opacity-40 pointer-coarse:min-h-11"
      >
        <Plus className="h-3.5 w-3.5" aria-hidden />Add skill
      </button>
    );
  }
  return (
    <div className="space-y-1.5 rounded-md border border-white/10 bg-white/[0.03] p-1.5">
      <div className="flex items-center gap-1.5">
        <label className="flex min-w-0 flex-1 items-center gap-1.5 rounded border border-white/10 bg-black/30 px-2">
          <Search className="h-3 w-3 shrink-0 text-white/40" aria-hidden />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search skills"
            aria-label="Search skills to add"
            className="min-h-7 w-full bg-transparent text-caption text-white/85 placeholder:text-white/35 focus:outline-none pointer-coarse:min-h-11"
          />
        </label>
        <button type="button" onClick={close} className="min-h-7 px-2 text-caption text-white/50 hover:text-white/80 pointer-coarse:min-h-11">
          Cancel
        </button>
      </div>
      {options.length === 0 ? (
        <p className="px-1 text-caption text-white/45">
          {query.trim() ? "No skills match." : "Every skill already has a row for this bot."}
        </p>
      ) : (
        <ul className="max-h-56 overflow-y-auto">
          {options.map((skill) => (
            <li key={skill.ref}>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  close();
                  onAdd(skill.ref);
                }}
                className={clsx(
                  "w-full rounded px-2 py-1 text-left transition-colors hover:bg-white/[0.06]",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:opacity-40 pointer-coarse:min-h-11",
                )}
              >
                <span className="block truncate text-caption text-white/85">{skill.name}</span>
                {skill.description && <span className="block truncate text-caption text-white/45">{skill.description}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="px-1 text-caption text-white/40">Adds the skill as Off. Change it to On or Injected after.</p>
    </div>
  );
}
