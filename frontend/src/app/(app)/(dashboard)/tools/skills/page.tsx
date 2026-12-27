"use client";

import { useCallback, useMemo } from "react";
import { ChevronRight } from "lucide-react";
import type { BotSkillSummary, BotSkillsView } from "@/app/tools/skills/api";
import { matchesFilter, matchesQuery, SKILL_FILTERS, skillUsage, type SkillFilter } from "@/app/tools/skills/model";
import { useToolsOption, useToolsPageControls } from "@/app/tools/toolsPageControls";
import {
  useBotsSkillOverview, useSkillAssignments, useSkillCatalog, useSkillWrites,
} from "@/app/tools/skills/useSkills";
import { useBotTagCatalog } from "@/app/tools/useBotTagCatalog";
import { useToolsContext } from "@/app/tools/useToolsContext";
import { useBotColors } from "@/lib/bots/useBotColors";
import Link from "@/lib/AppLink";
import { getPalette } from "@/lib/botColorUtils";
import { usePathname, useRouter, useSearchParams } from "@/lib/routing";
import { useBots } from "@/lib/useBots";
import { ADMIN_ONLY_NOTE, useIsAdmin } from "@/lib/useIsAdmin";
import ToolsPageShell from "../_components/ToolsPageShell";
import { PaneLoadError, PaneMessage, errorText } from "./_components/PaneMessage";
import { SkillDialog } from "./_components/SkillDialog";
import { SkillList, type BotLook } from "./_components/SkillList";
import { SkillSources } from "./_components/SkillSources";

/** One persistent catalog at every width. Selection is a deep-linked, portaled
 * dialog; it never replaces the catalog or its search/filter/sort state. */
export default function ToolsSkillsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const selectedRef = params.get("skill");
  const { selectedUser } = useToolsContext();
  const isAdmin = useIsAdmin();
  const catalog = useSkillCatalog();
  const overview = useBotsSkillOverview();
  const assignments = useSkillAssignments();
  const tagCatalog = useBotTagCatalog();
  const writes = useSkillWrites(selectedUser ?? null);
  // Per-skill rows read `origin` and `mode` straight from these views, so no
  // precedence rule is repeated client-side.
  const views = useMemo<BotSkillsView[]>(
    () => (overview.data?.bots ?? []).filter((bot): bot is BotSkillSummary => !bot.locked).map((bot) => bot.view), [overview.data],
  );
  const usage = useMemo(() => skillUsage(views), [views]);
  const botsRead = overview.data ? "ready" : overview.error ? "failed" : "loading";
  const viewsBySlug = useMemo(() => new Map(views.map((view) => [view.slug, view])), [views]);
  const { bots } = useBots({ includeInactive: true });
  const colors = useBotColors();
  const botsBySlug = useMemo(() => new Map(bots.map((bot) => [bot.slug, bot])), [bots]);
  const lookOf = useCallback((slug: string): BotLook => {
    const bot = botsBySlug.get(slug);
    return { bot, palette: bot ? getPalette(colors, bot.color) : null };
  }, [botsBySlug, colors]);
  const [filter, setFilter] = useToolsOption<SkillFilter>("/bots/skills", "filter", "all");
  const [query, setQuery] = useToolsOption<string>("/bots/skills", "query", "");
  const [sort, setSort] = useToolsOption<"name" | "size">("/bots/skills", "sort", "name");
  const skills = useMemo(
    () => (catalog.data ?? []).filter((skill) => matchesQuery(skill, query)), [catalog.data, query],
  );
  useToolsPageControls("/bots/skills", {
    search: { label: "Search skills", value: query, onChange: setQuery },
    choices: [
      { label: "Filter skills", value: filter, onChange: (v) => setFilter(v as SkillFilter), view: true,
        options: SKILL_FILTERS.map(({ key, label }) => ({
          value: key, label: catalog.data && (key === "all" || overview.data) ? `${label} ${skills.filter((skill) => matchesFilter(usage.get(skill.ref), key)).length}` : label,
        })) },
      { label: "Sort skills", value: sort, onChange: (v) => setSort(v as "name" | "size"),
        options: [{ value: "name", label: "Name" }, { value: "size", label: "Size" }] },
    ],
  });

  const select = (ref: string | null) => {
    const next = new URLSearchParams(params);
    if (ref) next.set("skill", ref);
    else next.delete("skill");
    const search = next.toString();
    router.push(search ? `${pathname}?${search}` : pathname);
  };
  const header = (
    <div className="flex flex-wrap items-end gap-x-4 gap-y-1 px-1 pt-1">
      <div className="min-w-0">
        <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-label text-white/50">
          <Link href="/bots" className="rounded hover:text-white/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">Bots</Link>
          <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          <span aria-current="page" className="text-white/70">Skills</span>
        </nav>
        <h1 className="text-title font-semibold text-[var(--text-primary)]">Skills</h1>
        <p className="text-body text-white/60">{isAdmin ? "Skills come from Git sources and are read-only here. Choose which bots get each one, and how."
          : `Skills come from Git sources. See which bots get each one, and how. ${ADMIN_ONLY_NOTE}`}</p>
      </div>
    </div>
  );
  return (
    <ToolsPageShell header={header} contentClassName="block" mainClassName="@container">
      <SkillSources />
      <section aria-label="Skill list" className="min-h-0 min-w-0 rounded-xl border border-white/[0.07] bg-white/[0.02]">
        {catalog.isLoading && <PaneMessage>Loading skills…</PaneMessage>}
        {catalog.error && <PaneLoadError what="Can't load skills" query={catalog} />}
        {!catalog.error && catalog.data?.length === 0 && <PaneMessage>No skills found in the configured sources.</PaneMessage>}
        {!!catalog.data?.length && <SkillList skills={skills} usage={usage} filter={filter} sort={sort}
          selected={selectedRef} onSelect={select} lookOf={lookOf} botsRead={botsRead}
          onGlobalMode={isAdmin ? (ref, mode) => writes.setGlobal.mutateAsync({ ref, mode }) : undefined} />}
        {overview.error && !!catalog.data?.length && <p className="px-4 pb-3 text-caption text-amber-200/80">Bot counts may be incomplete: {errorText(overview.error)}</p>}
      </section>
      <SkillDialog readOnly={!isAdmin} selectedRef={selectedRef} catalog={catalog.data ?? []} loading={catalog.isLoading} catalogQuery={catalog} onSelect={select}
        assignmentsLoading={overview.isLoading || assignments.isLoading}
        assignmentsFailed={[overview, assignments].find((query) => !query.data && query.error) ?? null}
        assignments={overview.data ? {
          overview: overview.data, views: viewsBySlug, assignments: assignments.data ?? [], tags: tagCatalog.data ?? [],
          tagsProblem: tagCatalog.isLoading ? "Loading tags…" : tagCatalog.error ? `Can't load tags: ${errorText(tagCatalog.error)}` : null,
          writes, lookOf,
        } : null} />
    </ToolsPageShell>
  );
}
