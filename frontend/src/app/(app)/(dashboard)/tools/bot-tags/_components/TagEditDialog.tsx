import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { ExternalLink, X } from "lucide-react";
import { toolsApi, type BotTag } from "@/app/tools/api";
import { useRefreshReadyTools, useSaveList, useSharedLists } from "@/app/tools/readyTools/useReadyTools";
import Link from "@/lib/AppLink";
import { autoTagColor, isTagColor, TAG_COLORS, TAG_SWATCH, tagChipClassName } from "@/lib/botTagColors";
import { Button, DiscardPrompt, EditorDialog, Input, Notice, Textarea, useSaveSection } from "@/lib/ui";
import { asSentence } from "@/lib/asSentence";
import { CapabilityPicker } from "./CapabilityPicker";
import { formatCapabilities, parseCapabilities } from "./capabilities";
import { instructionLength, MAX_TAG_INSTRUCTIONS, promptHistoryHref, useTagInstructions } from "./tagInstructions";
import { TagToolsSection } from "./TagToolsSection";
import {
  draftFrom, planTagSave, runTagSave, slugFromName,
  type TagPanelBase, type TagSaveSection,
} from "./tagPanelState";

export type TagDialogFocus = "instructions" | "name" | "tools";

function Section({ title, aside, ref, children }: { title: string; aside?: ReactNode; ref?: Ref<HTMLElement>; children: ReactNode }) {
  return (
    <section ref={ref} className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-caption font-semibold uppercase tracking-[0.12em] text-white/60">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/**
 * TASK-1971: pick the tag's chip color from the palette, or Auto (a stable
 * color from the slug). A radio group: arrow keys move, the chip previews it.
 */
function ColorSwatches({ value, slug, disabled, onChange }: {
  value: string;
  slug: string;
  disabled: boolean;
  onChange: (color: string) => void;
}) {
  const preview = slug || "new_tag";
  const auto = autoTagColor(preview);
  const options: { key: string; label: string; swatch: string }[] = [
    { key: "", label: `Auto (${auto})`, swatch: TAG_SWATCH[auto] },
    ...TAG_COLORS.map((key) => ({ key, label: key, swatch: TAG_SWATCH[key] })),
  ];
  const current = isTagColor(value) ? value : "";
  const move = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = options[(index + step + options.length) % options.length];
    onChange(next.key);
    (e.currentTarget.parentElement?.children[(index + step + options.length) % options.length] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="space-y-2">
      <div role="radiogroup" aria-label="Tag color" className="flex flex-wrap gap-1.5">
        {options.map((option, index) => {
          const checked = option.key === current;
          return (
            <button key={option.key || "auto"} type="button" role="radio" aria-checked={checked} aria-label={option.label}
              title={option.label} disabled={disabled} tabIndex={checked ? 0 : -1}
              onClick={() => onChange(option.key)} onKeyDown={(e) => move(e, index)}
              className={`touch-hit relative flex h-8 items-center justify-center rounded-full border transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 ${
                option.key ? "w-8" : "gap-1.5 px-2.5"
              } ${checked ? "border-white/80 ring-1 ring-white/60" : "border-white/15 hover:border-white/40"}`}>
              <span aria-hidden className={`h-4 w-4 rounded-full ${option.swatch} ${option.key ? "" : "opacity-60"}`} />
              {!option.key && <span className="text-caption text-white/70">Auto</span>}
            </button>
          );
        })}
      </div>
      <p className="flex items-center gap-2 text-caption text-white/55">
        Preview
        <span className={`rounded border px-1.5 font-mono text-caption leading-[1.4] ${tagChipClassName(preview, { kind: "role", color: current || null })}`}>{preview}</span>
      </p>
    </div>
  );
}

/**
 * The one tag editor (TASK-1525), opened from a row's Edit, its prompt chip
 * (focused on Instructions) or New tag. Centred on desktop, full screen on a
 * phone. Instructions first, then ready tools, details and capabilities; one Save. Bots
 * stay on the list row, not here.
 */
export function TagEditDialog({ tag, focus, selectedUser, onSaved, onChanged, onClose }: {
  tag: BotTag | null;
  focus: TagDialogFocus | null;
  selectedUser: string;
  /** Everything saved: close and report. */
  onSaved: (message: string) => void;
  /** Some write landed (also on a partial failure): follow the tag's slug and refetch. */
  onChanged: (slug: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const loaded = useTagInstructions(tag?.prompt_key);
  // Once loaded, stay loaded: a rename that moves the prompt key refetches, and a remount would drop the draft.
  const [ready, setReady] = useState(!tag?.prompt_key || loaded.isSuccess);
  if (!ready && (!tag?.prompt_key || loaded.isSuccess)) setReady(true);
  const base: TagPanelBase = { tag, instructions: loaded.data?.body ?? "", instructionsMissing: loaded.data?.missing ?? false };
  return (
    <DialogBody key={ready ? "ready" : "loading"} base={base} ready={ready} focus={focus} usedBy={tag?.used_by ?? []}
      loadError={loaded.error ? (loaded.error instanceof Error ? loaded.error.message : "request failed") : null}
      onRetry={() => void loaded.refetch()} selectedUser={selectedUser}
      onSaved={onSaved} onChanged={onChanged} onClose={onClose} />
  );
}

function DialogBody({ base: opened, ready, focus, usedBy, loadError, onRetry, selectedUser, onSaved, onChanged, onClose }: {
  base: TagPanelBase; ready: boolean; focus: TagDialogFocus | null; usedBy: BotTag["used_by"];
  loadError: string | null; onRetry: () => void; selectedUser: string;
  onSaved: (message: string) => void; onChanged: (slug: string) => Promise<void> | void; onClose: () => void;
}) {
  const initial = draftFrom(opened);
  // After a partial save the dialog edits what the server now has, so the saved part is no longer dirty.
  const [saved, setBase] = useState(opened);
  const lists = useSharedLists();
  const base: TagPanelBase = { ...saved, tools: saved.tag ? lists.data?.tags[saved.tag.slug] ?? [] : [] };
  const [tools, setTools] = useState<readonly string[] | null>(null);
  const saveList = useSaveList();
  const refreshLists = useRefreshReadyTools();
  const [fields, setFields] = useState({ slug: initial.slug, name: initial.name, description: initial.description, instructions: initial.instructions, color: initial.color });
  const [caps, setCaps] = useState<string[]>(() => parseCapabilities(initial.capabilities));
  const [pending, setPending] = useState("");
  const [slugTouched, setSlugTouched] = useState(!!opened.tag);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ section: TagSaveSection; error: string; changed?: boolean } | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const registry = useQuery({ queryKey: ["bot-tag-capabilities"], queryFn: toolsApi.listBotTagCapabilities, staleTime: 30_000 });
  const instructionsRef = useRef<HTMLTextAreaElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const toolsRef = useRef<HTMLElement>(null);
  // Effects, not autoFocus: the body remounts when instructions finish loading.
  useEffect(() => {
    if (!ready) return;
    const section = focus === "tools" ? toolsRef.current : null;
    const body = section?.parentElement;
    // Only the body: scrollIntoView also moves the dialog's frame, which takes the title off screen.
    if (section && body) body.scrollTop += section.getBoundingClientRect().top - body.getBoundingClientRect().top - 16;
    const el = focus === "instructions" ? instructionsRef.current : focus === "name" ? nameRef.current : null;
    el?.focus();
    // Continue writing where the instructions end.
    if (el) el.setSelectionRange(el.value.length, el.value.length);
  }, [ready, focus]);

  const draft = { ...fields, tools, capabilities: formatCapabilities([...new Set([...caps, ...parseCapabilities(pending)])]) };
  const plan = planTagSave(base, draft);
  const dirty = ready && plan.dirty;
  const length = instructionLength(fields.instructions);
  const creating = base.tag === null;
  const set = (patch: Partial<typeof fields>) => {
    setFields((f) => {
      const next = { ...f, ...patch };
      if (!slugTouched && patch.name !== undefined) next.slug = slugFromName(patch.name);
      return next;
    });
    setConfirmDiscard(false);
  };
  // Saved from this dialog; leaving the page (Version history, Back) asks first.
  useSaveSection({ dirty, discard: onClose });
  const requestClose = () => (dirty ? setConfirmDiscard(true) : onClose());

  const save = async () => {
    if (plan.invalid) return;
    setSaving(true);
    setFailure(null);
    const result = await runTagSave(base, plan, {
      create: (identity) => toolsApi.createBotTag(identity),
      update: (slug, patch) => toolsApi.updateBotTag(slug, patch),
      saveTools: (slug, change) => saveList.mutateAsync({ target: { kind: "tag", slug }, ...change }),
      saveInstructions: (slug, body, expectedBody) => toolsApi.saveBotTagInstructions(slug, body, selectedUser, expectedBody),
      clearInstructions: (slug) => toolsApi.clearBotTagInstructions(slug),
    });
    // Before the tag's own refresh, so a renamed tag opens on its list.
    if (result.ok || result.detailsSaved) await refreshLists();
    setSaving(false);
    if (result.ok) {
      await onChanged(result.slug);
      onSaved(creating ? `Created ${result.slug}.` : `Saved ${result.slug}.`);
      return;
    }
    if (result.detailsSaved) {
      const { slug, name, description, capabilities, color } = plan.identity;
      setBase((b) => ({ ...b, instructions: result.newerInstructions ?? b.instructions, tag: { slug, name, description, capabilities, color, prompt_key: b.tag?.prompt_key ?? null } }));
      setCaps(capabilities);
      setPending("");
      setSlugTouched(true);
      void onChanged(result.slug);
    }
    setFailure({ section: result.failed, error: result.error, changed: result.newerInstructions !== undefined });
  };

  const header = (<>
    <div className="min-w-0 flex-1">
      <h2 className="truncate text-title font-semibold text-white/90">{creating ? "New tag" : `Edit ${base.tag?.name}`}</h2>
      {!creating && <p className="font-mono text-label text-white/55">{base.tag?.slug}</p>}
    </div>
    <Button variant="icon" aria-label="Close" disabled={saving} onClick={requestClose}><X className="h-4 w-4" /></Button>
  </>);

  const footer = confirmDiscard ? (
    <DiscardPrompt onDiscard={onClose} onKeep={() => setConfirmDiscard(false)} />
  ) : (<>
    <span className="min-w-0 flex-1 text-caption text-white/55">{plan.invalid && plan.invalid !== "No changes." && dirty ? plan.invalid : dirty ? "Unsaved changes" : ""}</span>
    <Button size="sm" variant="secondary" disabled={saving} onClick={requestClose}>Cancel</Button>
    <Button size="sm" variant="primary" loading={saving} disabled={saving || !ready || plan.invalid !== null}
      title={plan.invalid ?? undefined} onClick={() => void save()}>
      {creating ? "Create tag" : "Save"}
    </Button>
  </>);

  return (
    <EditorDialog label={creating ? "New tag" : `Edit ${base.tag?.name} tag`} size="editor"
      onClose={confirmDiscard ? () => setConfirmDiscard(false) : requestClose} closeDisabled={saving}
      header={header} footer={footer} bodyClassName="space-y-6 px-4 py-5 sm:px-6">
      {failure && (
        <Notice tone="error">
          {failure.changed ? failure.error : failure.section === "instructions"
            ? <>Details saved, but the instructions didn&apos;t: {asSentence(failure.error)} They&apos;re still here; Save tries again.</>
            : failure.section === "tools"
            ? <>The tools didn&apos;t save: {asSentence(failure.error)} They&apos;re still here; Save tries again.</>
            : <>Details didn&apos;t save: {asSentence(failure.error)} Nothing was changed.</>}
        </Notice>
      )}

      <Section title="Instructions" aside={base.tag?.prompt_key ? (
        <Link href={promptHistoryHref(base.tag.prompt_key)} className="inline-flex items-center gap-1 text-caption text-sky-300 hover:text-sky-200">
          Version history<ExternalLink className="h-3 w-3" />
        </Link>
      ) : undefined}>
        {loadError ? (
          <Notice tone="error" action={<Button size="sm" variant="secondary" onClick={onRetry}>Retry</Button>}>Instructions didn&apos;t load: {asSentence(loadError)} Save is off until they do.</Notice>
        ) : !ready ? (
          <div className="h-48 animate-pulse rounded-lg border border-white/10 bg-white/[0.03]" aria-label="Loading instructions" />
        ) : (<>
          {base.instructionsMissing && (
            <Notice tone="warning">
              This tag points at a prompt that no longer exists, so bots see only its description. Saving writes it again.
            </Notice>
          )}
          <Textarea autoGrow minRows={8} maxRows={24} style={{ maxHeight: "max(36rem, 62dvh)" }} value={fields.instructions} disabled={saving} ref={instructionsRef}
            className={`resize-none font-mono text-label leading-relaxed ${failure?.section === "instructions" ? "border-red-400/50" : ""}`}
            aria-label={`Instructions for bots tagged ${fields.name || "this tag"}`}
            placeholder="What should every bot with this tag be told? Leave empty for none."
            onChange={(e) => set({ instructions: e.target.value })} />
          <p className="flex flex-wrap justify-between gap-x-3 text-caption text-white/55">
            <span>Bots pick up a change at their next session.</span>
            <span className={`tabular-nums ${length > MAX_TAG_INSTRUCTIONS ? "text-red-300" : ""}`}>
              {length.toLocaleString()} / {MAX_TAG_INSTRUCTIONS.toLocaleString()}
            </span>
          </p>
        </>)}
      </Section>

      <Section title="Tools always ready" ref={toolsRef}>
        <TagToolsSection slug={base.tag?.slug ?? null} name={fields.name.trim() || "new"} usedBy={usedBy}
          lists={lists.data} error={lists.error} onRetry={() => void lists.refetch()}
          tools={tools ?? base.tools ?? []} disabled={saving}
          onChange={(next) => { setTools(next); setConfirmDiscard(false); }} />
      </Section>

      <Section title="Details">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-label text-white/65">Name
            <Input value={fields.name} disabled={saving} placeholder="Researcher" className="mt-1" ref={nameRef}
              onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label className="text-label text-white/65">Slug
            <Input value={fields.slug} disabled={saving} placeholder="researcher" className="mt-1 font-mono"
              onChange={(e) => { setSlugTouched(true); set({ slug: e.target.value }); }} />
          </label>
        </div>
        {base.tag && plan.patch.slug && (usedBy.length > 0
            ? <Notice tone="warning" size="sm" live>{`Renames ${base.tag.slug} to ${plan.patch.slug} on ${usedBy.length} bot${usedBy.length === 1 ? "" : "s"}. Anything that names the old slug in text won't follow.`}</Notice>
            : <p role="status" className="text-caption text-amber-200/90">Saving renames {base.tag.slug} to {plan.patch.slug}.</p>)}
        <label className="block text-label text-white/65">Description
          <Textarea value={fields.description} disabled={saving} rows={2} className="mt-1" onChange={(e) => set({ description: e.target.value })} />
        </label>
      </Section>

      <Section title="Color">
        <ColorSwatches value={fields.color} slug={fields.slug.trim().toLowerCase()} disabled={saving}
          onChange={(color) => set({ color })} />
      </Section>

      <Section title="Capabilities">
        <p className="text-caption text-white/55">What bots with this tag may do. Routing and instructions refer to these instead of the slug, so a rename breaks nothing.</p>
        <CapabilityPicker selected={caps} pending={pending} known={registry.data ?? []} loading={registry.isLoading}
          disabled={saving} onChange={(t, p) => { setCaps(t); setPending(p); setConfirmDiscard(false); }} />
      </Section>
    </EditorDialog>
  );
}
