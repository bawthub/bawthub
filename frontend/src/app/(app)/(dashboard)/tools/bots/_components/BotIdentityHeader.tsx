import { type Dispatch, type SetStateAction, useId, useState } from "react";
import { Lock, Plus, ShieldCheck, X } from "lucide-react";
import Link from "@/lib/AppLink";
import { withTag } from "@/lib/botTags";
import { tagChipClassName } from "@/lib/botTagColors";
import { useBotTagCatalog } from "@/app/tools/useBotTagCatalog";
import { addableTagOptions, currentTagChips, ungrantedGrantTags, type TagChip } from "../_lib/tagChips";
import type { BotEditorForm } from "../_lib/types";
import { Notice } from "@/lib/ui/Notice";

const NEUTRAL_CHIP = "border-white/15 bg-white/[0.06] text-white/80";

/**
 * Tags remain bot settings. Grant tags are managed on the Tags page. Renders
 * items for the bot header's wrapping row: the chips, then a full-width line
 * for the picker and any problem.
 */
export function BotEditorTags({ form, setForm, draft = false, readOnly = false }: {
  form: BotEditorForm;
  setForm: Dispatch<SetStateAction<BotEditorForm | null>>;
  /** A bot that doesn't exist yet: nothing can be granted to it, and Create saves its tags. */
  draft?: boolean;
  /** Just the tags, for someone who isn't an admin. */
  readOnly?: boolean;
}) {
  const ids = useId();
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const catalog = useBotTagCatalog();
  const tags = form.tags;
  const known = tags !== null && !!catalog.data;
  const editable = known && !readOnly;
  const chips = currentTagChips(tags, catalog.data);
  const options = addableTagOptions(tags, catalog.data);
  const grantsToOffer = draft ? [] : ungrantedGrantTags(tags, catalog.data);
  const setTag = (tagSlug: string, on: boolean) =>
    setForm((prev) => (prev && prev.tags ? { ...prev, tags: withTag(prev.tags, tagSlug, on) } : prev));

  return (
    <>
      <div role="group" aria-label="Bot tags" className="order-last flex min-w-0 basis-full flex-wrap items-center gap-1.5 @[900px]:order-none @[900px]:flex-1 @[900px]:basis-0">
          {chips.map((chip) => <TagChipView key={chip.slug} chip={chip} editable={editable} onRemove={() => setTag(chip.slug, false)} />)}
          {known && chips.length === 0 && <span className="text-caption text-white/35">No tags</span>}
          {editable && (
            <button
              type="button"
              onClick={() => setTagPickerOpen((open) => !open)}
              aria-expanded={tagPickerOpen}
              aria-controls={`${ids}-tags`}
              className={`touch-hit inline-flex min-h-7 items-center gap-1 rounded-full border border-dashed px-2.5 py-0.5 text-caption font-medium transition-colors ${tagPickerOpen ? "border-cyan-300/50 bg-cyan-400/10 text-cyan-100" : "border-white/25 text-white/65 hover:border-white/40 hover:text-white/90"}`}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden /> Add tag
            </button>
          )}
        </div>

      {(tags === null || catalog.error || catalog.isPending || (tagPickerOpen && editable)) && (
        <div className="order-last min-w-0 basis-full space-y-2">
        {tags === null && (
          <Notice tone="warning" size="sm">
            This bot&apos;s tags couldn&apos;t be read. {readOnly ? "Reload the profile to try again." : "Reload the profile before changing them; saving leaves them untouched."}
          </Notice>
        )}
        {catalog.error && (
          <p role="alert" className="text-caption text-red-300">
            Tag catalog unavailable: {catalog.error instanceof Error ? catalog.error.message : "request failed"}
          </p>
        )}
        {catalog.isPending && <p className="text-caption text-white/40">Loading tags…</p>}

        {tagPickerOpen && editable && (
          <div id={`${ids}-tags`} className="space-y-2 rounded-xl border border-white/10 bg-black/25 p-2">
            {(["Behaviour", "Custom tags"] as const).map((group) => {
              const rows = options.filter((option) => option.group === group);
              if (rows.length === 0) return null;
              return (
                <div key={group} className="space-y-1">
                  <p className="px-1 text-caption uppercase tracking-[0.12em] text-white/30">{group}</p>
                  <ul className="space-y-0.5">
                    {rows.map((option) => (
                      <li key={option.slug}>
                        <button
                          type="button"
                          onClick={() => setTag(option.slug, true)}
                          className="flex w-full min-w-0 items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.06]"
                        >
                          <span className={`shrink-0 rounded-full border px-2 py-0.5 text-caption font-medium ${tagChipClassName(option.slug, option.catalog) ?? NEUTRAL_CHIP}`}>{option.name}</span>
                          <span className="min-w-0 pt-0.5 text-caption leading-snug text-white/45">{option.description}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
            {options.length === 0 && <p className="px-1 text-caption text-white/40">This bot already has every tag in the catalog.</p>}
            {grantsToOffer.length > 0 && (
              <div className="space-y-1 border-t border-white/10 pt-2">
                <p className="px-1 text-caption uppercase tracking-[0.12em] text-grant-gold/70">Grants</p>
                {grantsToOffer.map((tag) => (
                  <p key={tag.slug} className="flex items-start gap-2 px-2 text-caption text-white/45">
                    <Lock className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                    <span className="min-w-0">
                      <span className="font-semibold text-white/65">{tag.name}</span> · {tag.description || tag.slug}{" "}
                      <Link href="/bots/tags" className="underline underline-offset-2 hover:text-white/80">Grant on Bot Tags</Link>
                    </span>
                  </p>
                ))}
              </div>
            )}
            <div className="flex justify-between gap-2 px-1 pt-1">
              <span className="text-caption text-white/35">{!draft && "Tag changes are saved with Save."}</span>
              <Link href="/bots/tags" className="text-caption text-white/45 underline-offset-2 hover:text-white/80 hover:underline">Manage tags</Link>
            </div>
          </div>
        )}
        </div>
      )}
    </>
  );
}

function TagChipView({ chip, editable, onRemove }: { chip: TagChip; editable: boolean; onRemove: () => void }) {
  if (chip.kind === "grant") {
    return (
      <Link
        href="/bots/tags"
        title={`${chip.description} Granted on Bot Tags; revoke there.`}
        className="grant-gold-panel inline-flex min-h-7 items-center gap-1 rounded-full px-2.5 py-0.5 text-caption font-semibold"
      >
        <ShieldCheck className="h-3.5 w-3.5 text-grant-gold" aria-hidden />
        <span className="grant-gold-text">{chip.name}</span>
      </Link>
    );
  }
  if (chip.kind === "implied") {
    return (
      <span title={chip.description} className="inline-flex min-h-7 items-center rounded-full border border-dashed border-white/20 px-2.5 py-0.5 text-caption text-white/50">
        {chip.name} (implied)
      </span>
    );
  }
  const tone = chip.kind === "unknown" ? "border-amber-300/35 bg-amber-400/10 text-amber-100" : tagChipClassName(chip.slug, chip.catalog) ?? NEUTRAL_CHIP;
  return (
    <span title={chip.description} className={`inline-flex min-h-7 max-w-full items-center gap-0.5 rounded-full border py-0.5 pl-2.5 ${editable ? "pr-1" : "pr-2.5"} text-caption font-medium ${tone}`}>
      <span className="truncate">{chip.name}</span>
      {editable && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove tag ${chip.name}`}
          className="touch-hit inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full opacity-70 hover:bg-white/15 hover:opacity-100"
        >
          <X className="h-3 w-3" aria-hidden />
        </button>
      )}
    </span>
  );
}
