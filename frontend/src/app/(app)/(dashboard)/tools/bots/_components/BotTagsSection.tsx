import type { Dispatch, SetStateAction } from "react";
import { Lock, ShieldCheck } from "lucide-react";
import Link from "@/lib/AppLink";
import { isGrantTag } from "@/lib/botGrants";
import { BEHAVIOR_TAG, withTag } from "@/lib/botTags";
import { tagChipClassName } from "@/lib/botTagColors";
import type { BotTag } from "@/app/tools/api";
import { useBotTagCatalog } from "@/app/tools/useBotTagCatalog";
import { ToggleButton } from "./ToggleButton";
import type { BotEditorForm } from "../_lib/types";
import { BEHAVIOR_ORDER } from "../_lib/tagChips";

/**
 * TASK-1329 tag picker (BOT_TAGS.md §9): behaviour tags (system vocabulary,
 * locked definitions) apart from custom tags, each with its catalog description.
 * Edits the form only; the page's Save sends `tags` when the set changed.
 * Grant tags (TASK-1609) are shown, never toggled: they move only on the
 * bot-tags page with a reason, and the profile write refuses them.
 */
export function BotTagsSection({
  form,
  setForm,
}: {
  form: BotEditorForm;
  setForm: Dispatch<SetStateAction<BotEditorForm | null>>;
}) {
  const catalog = useBotTagCatalog();
  const tags = form.tags;
  const rows = catalog.data ?? [];
  const grants = rows.filter((tag) => isGrantTag(tag.slug));
  const behavior = rows
    .filter((tag) => tag.kind === "behavior" && !isGrantTag(tag.slug))
    .sort((a, b) => BEHAVIOR_ORDER.indexOf(a.slug) - BEHAVIOR_ORDER.indexOf(b.slug));
  const roles = rows.filter((tag) => tag.kind === "role" && !isGrantTag(tag.slug));
  const known = new Set(rows.map((tag) => tag.slug));
  const unknown = catalog.data ? (tags ?? []).filter((slug) => !known.has(slug)) : [];
  const editable = tags !== null && !!catalog.data;
  const isPrivate = tags?.includes(BEHAVIOR_TAG.private) ?? false;

  const toggle = (slug: string) => {
    if (!tags) return;
    setForm((prev) => (prev && prev.tags ? { ...prev, tags: withTag(prev.tags, slug, !prev.tags.includes(slug)) } : prev));
  };

  const tagRow = (tag: BotTag) => {
    const on = tags?.includes(tag.slug) ?? false;
    const implied = tag.slug === BEHAVIOR_TAG.noGlobalSearch && isPrivate;
    return (
      <li key={tag.slug} className="flex items-start gap-2">
        <ToggleButton
          label={implied && !on ? `${tag.name} (implied)` : tag.name}
          active={on || implied}
          activeClassName={tagChipClassName(tag.slug, tag)}
          disabled={!editable || (implied && !on)}
          onClick={() => toggle(tag.slug)}
          title={implied ? "Private bots are always excluded from global search" : tag.slug}
        />
        <p className="pt-0.5 text-caption leading-snug text-white/40">{tag.description || tag.slug}</p>
      </li>
    );
  };

  const grantRow = (tag: BotTag) => {
    const held = tags?.includes(tag.slug) ?? false;
    return (
      <li key={tag.slug} className={`flex items-start gap-2 rounded-md px-1.5 py-1 ${held ? "grant-gold-panel" : "border border-white/10"}`}>
        <span className={`inline-flex shrink-0 items-center gap-1 text-caption font-semibold ${held ? "grant-gold-text" : "text-white/45"}`}>
          {held ? <ShieldCheck className="h-3.5 w-3.5 text-grant-gold" aria-hidden /> : <Lock className="h-3 w-3" aria-hidden />}
          {tag.name}{held ? "" : " (not granted)"}
        </span>
        <p className="min-w-0 flex-1 pt-0.5 text-caption leading-snug text-white/45">
          {tag.description || tag.slug}{" "}
          <Link href="/bots/tags" className="underline underline-offset-2 hover:text-white/80">
            {held ? "Revoke on Bot Tags" : "Grant on Bot Tags"}
          </Link>
        </p>
      </li>
    );
  };

  return (
    <div className="rounded-lg border border-white/10 bg-black/20 p-2 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-caption uppercase tracking-[0.14em] text-white/35">Tags</p>
        <Link href="/bots/tags" className="text-caption text-white/45 underline-offset-2 hover:text-white/80 hover:underline">
          Manage tags
        </Link>
      </div>

      {tags === null && (
        <p role="status" className="rounded-md border border-amber-300/25 bg-amber-400/10 px-2 py-1.5 text-caption text-amber-100">
          This bot&apos;s tags couldn&apos;t be read. Reload the profile before changing them; saving leaves them untouched.
        </p>
      )}
      {catalog.error && (
        <p role="alert" className="text-caption text-red-300">
          Tag catalog unavailable: {catalog.error instanceof Error ? catalog.error.message : "request failed"}
        </p>
      )}
      {catalog.isPending && <p className="text-caption text-white/40">Loading tags…</p>}

      {grants.length > 0 && (
        <div className="space-y-1">
          <p className="text-caption uppercase tracking-[0.12em] text-grant-gold/70">Grants</p>
          <ul className="space-y-1">{grants.map(grantRow)}</ul>
        </div>
      )}

      {behavior.length > 0 && (
        <div className="space-y-1">
          <p className="text-caption uppercase tracking-[0.12em] text-white/25">Behaviour</p>
          <ul className="space-y-1">{behavior.map(tagRow)}</ul>
        </div>
      )}

      {catalog.data && (
        <div className="space-y-1">
          <p className="text-caption uppercase tracking-[0.12em] text-white/25">Custom tags</p>
          {roles.length > 0 ? <ul className="space-y-1">{roles.map(tagRow)}</ul> : <p className="text-caption text-white/35">No custom tags yet.</p>}
        </div>
      )}

      {unknown.length > 0 && (
        <div className="space-y-1">
          <p className="text-caption uppercase tracking-[0.12em] text-white/25">Not in catalog</p>
          <div className="flex flex-wrap gap-1">
            {unknown.map((slug) => (
              <ToggleButton key={slug} label={slug} active activeClassName={tagChipClassName(slug)} onClick={() => toggle(slug)} disabled={!editable} title="Assigned but missing from the catalog; click to remove" />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
