"use client";

// Shared UI for the Home, Menu and Tools navigation editors. Layout chrome,
// the destination library, alerts, delete confirmation and the save bar live
// here once; editors only render their menu-specific preview and inspector.

import clsx from "clsx";
import { Bot, ExternalLink, Eye, EyeOff, Link2, Loader2, Pencil, Plus, RotateCcw, Save, Search, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Badge, Button, FormSheet, Input } from "@/lib/ui";
import { SegmentedControl } from "@/lib/ui/SegmentedControl";
import { BotSelect } from "@/app/chat/BotSelect";
import type { BotRecord } from "@/lib/useBots";
import type { NavCustomDestination, NavigationPayload } from "@/lib/navigation/types";
import { navigationTargetIdentity, normalizeSiteHref } from "@/lib/navigation/targets";
import StickyActionBar from "../_components/StickyActionBar";
import {
  EMPTY_LINK_FORM,
  botEmoji,
  botName,
  customDestinationFrom,
  isCustomHref,
  isExternalHref,
  type CustomLinkForm,
  type MenuDraftEditor,
} from "./editorState";

type CatalogEntry = NavigationPayload["catalog"][number];
type LibraryMode = "pages" | "bots" | "link";

export function NavigationAccessNotice() {
  return <Notice title="Navigation access required">This page is limited to navigation administrators.</Notice>;
}

export function DraftBadge({ dirty, count, noun }: { dirty: boolean; count: number; noun: string }) {
  return <Badge tone={dirty ? "warn" : "stale"} size="md">{dirty ? "Draft changed" : `${count} ${noun}`}</Badge>;
}

export function EditorHeader({ title, description, badge }: { title: string; description: string; badge: ReactNode }) {
  return (
    <div className="mb-4 flex items-center justify-between gap-3">
      <div>
        <h2 className="text-reading font-semibold text-[var(--text-primary)]">{title}</h2>
        <p className="mt-0.5 text-body text-[var(--text-secondary)]">{description}</p>
      </div>
      {badge}
    </div>
  );
}

/** Offline notice + save error for an editor. */
export function EditorAlerts({ editor }: { editor: MenuDraftEditor }) {
  const { navigation, saveError } = editor;
  return (
    <>
      {navigation.isError ? <Notice title="Using cached navigation">Saving is disabled until the live navigation API reconnects.</Notice> : null}
      {saveError ? (
        <div role="alert" className="mb-4 rounded-2xl border border-amber-300/25 bg-amber-400/10 p-4 text-body text-amber-100">
          <p className="font-semibold">{saveError.status === 409 ? "Navigation changed elsewhere" : "Could not save navigation"}</p>
          <p className="mt-1 text-amber-100/75">{saveError.message}</p>
          {saveError.status === 409 ? (
            <Button type="button" variant="secondary" size="lg" onClick={() => void navigation.refetch()} className="mt-3">Reload current version</Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/** Library | preview | inspector grid. Panels collapse into sheets below xl/2xl. */
export function EditorWorkspace({ library, inspector, wideInspector = false, children }: {
  library: { title: string; content: ReactNode };
  inspector: { title: string; content: ReactNode };
  wideInspector?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={clsx("grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-[280px_minmax(0,1fr)]", wideInspector ? "2xl:grid-cols-[280px_minmax(0,1fr)_320px]" : "2xl:grid-cols-[280px_minmax(0,1fr)_300px]")}>
      <WorkspacePanel title={library.title} eyebrow="Library" className="hidden self-start xl:sticky xl:top-4 xl:block">{library.content}</WorkspacePanel>
      {children}
      <WorkspacePanel title={inspector.title} eyebrow="Inspector" className="hidden self-start 2xl:sticky 2xl:top-4 2xl:block">{inspector.content}</WorkspacePanel>
    </div>
  );
}

/** The preview column: header with Add/Edit actions (+ optional extra), then content. */
export function PreviewSection({ label, title, badge, hint, editLabel, canEdit, onAdd, onEdit, extraAction, children }: {
  label: string;
  title: string;
  badge?: ReactNode;
  hint: string;
  editLabel: string;
  canEdit: boolean;
  onAdd: () => void;
  onEdit: () => void;
  extraAction?: { label: string; shortLabel: string; icon: ReactNode; onClick: () => void };
  children: ReactNode;
}) {
  const mobileButton = "min-h-11 min-w-0 px-2";
  return (
    <section aria-label={label} className="min-w-0 self-start overflow-hidden rounded-2xl border border-sky-200/[0.12] bg-[radial-gradient(circle_at_top,rgba(56,189,248,0.07),transparent_42%)] shadow-[0_6px_18px_rgba(2,6,23,0.18)]">
      <div className="border-b border-white/[0.08] bg-[var(--surface-1)] px-3 py-3 sm:px-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-body font-semibold text-[var(--text-primary)]">{title}</h3>
              {badge}
            </div>
            <p className="mt-1 text-caption leading-relaxed text-[var(--text-secondary)]">{hint}</p>
          </div>
          <div className="hidden shrink-0 gap-2 sm:flex">
            <Button type="button" variant="secondary" size="md" onClick={onAdd} className="xl:hidden"><Plus className="h-3.5 w-3.5" /> Add item</Button>
            <Button type="button" variant="secondary" size="md" disabled={!canEdit} onClick={onEdit} className="2xl:hidden"><Pencil className="h-3.5 w-3.5" /> {editLabel}</Button>
            {extraAction ? <Button type="button" variant="secondary" size="md" onClick={extraAction.onClick}><Plus className="h-3.5 w-3.5" /> {extraAction.label}</Button> : null}
          </div>
        </div>
        <div className={clsx("mt-3 grid gap-2 sm:hidden", extraAction ? "grid-cols-3" : "grid-cols-2")}>
          <Button type="button" variant="secondary" size="md" onClick={onAdd} className={mobileButton}><Plus className="h-3.5 w-3.5" /> Add</Button>
          <Button type="button" variant="secondary" size="md" disabled={!canEdit} onClick={onEdit} className={mobileButton}><Pencil className="h-3.5 w-3.5" /> Edit</Button>
          {extraAction ? <Button type="button" variant="secondary" size="md" onClick={extraAction.onClick} className={mobileButton}>{extraAction.icon} {extraAction.shortLabel}</Button> : null}
        </div>
      </div>
      {children}
    </section>
  );
}

export function DeleteConfirmSheet({ label, description, menuName, onCancel, onConfirm }: {
  label: string;
  description: string;
  menuName: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <FormSheet title={`Remove ${label}?`} description={description} icon={<SheetIcon danger><Trash2 className="h-5 w-5" /></SheetIcon>} onClose={onCancel}>
      <div className="mx-auto max-w-lg">
        <div className="rounded-2xl border border-red-300/15 bg-red-400/[0.06] p-4 text-body leading-relaxed text-red-50/80">The change stays in this draft until you save {menuName} navigation.</div>
        <div className="mt-5 grid grid-cols-2 gap-3">
          <Button type="button" variant="secondary" size="lg" onClick={onCancel}>Keep it</Button>
          <Button type="button" variant="danger" size="lg" onClick={onConfirm}><Trash2 className="h-4 w-4" /> Remove</Button>
        </div>
      </div>
    </FormSheet>
  );
}

export function EditorActionBar({ editor, menuName, onDiscard, onSave }: {
  editor: MenuDraftEditor;
  menuName: string;
  onDiscard: () => void;
  onSave: () => void;
}) {
  return (
    <StickyActionBar
      dirty={editor.dirty}
      saving={editor.saving}
      message={editor.dirty ? `${menuName} navigation has unsaved changes` : undefined}
      secondaryAction={<Button type="button" variant="ghost" size="lg" onClick={onDiscard}><RotateCcw className="h-4 w-4" /> Discard</Button>}
      primaryAction={(
        <Button type="button" variant="primary" size="lg" disabled={editor.saving || editor.navigation.isError} onClick={onSave}>
          {editor.saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save {menuName}
        </Button>
      )}
    />
  );
}

/**
 * Pages / Bots / Link picker. Owns its search, bot and link-form state; the
 * editor decides where added items land.
 */
export function LibraryPanel({
  catalog, usedTargets, bots, onAddDestination, onAddCustom, onAddPath, customDestinations, onSelectCustom, renderIcon, pagesIcon, idPrefix,
  emptyText, botHint, placement, roomy = false,
}: {
  catalog: CatalogEntry[];
  usedTargets: Set<string>;
  bots: BotRecord[];
  /** `emoji` is the picked bot's avatar emoji for bot destinations; emoji-less menus ignore it. */
  onAddDestination: (key: string, params?: Record<string, string>, label?: string, emoji?: string) => void;
  onAddCustom?: (custom: NavCustomDestination) => void;
  /** Per-user lists save an internal path, never create an admin destination. */
  onAddPath?: (path: string, label?: string) => void;
  customDestinations?: NavCustomDestination[];
  onSelectCustom?: (customId: string) => void;
  renderIcon: (destination: CatalogEntry) => ReactNode;
  pagesIcon: ReactNode;
  idPrefix: string;
  emptyText: string;
  botHint: string;
  /** Optional "where does it go" control rendered above the tabs. */
  placement?: ReactNode;
  roomy?: boolean;
}) {
  const [mode, setMode] = useState<LibraryMode>("pages");
  const [search, setSearch] = useState("");
  const [selectedBot, setSelectedBot] = useState("");
  const [linkForm, setLinkForm] = useState<CustomLinkForm>(EMPTY_LINK_FORM);
  const term = search.trim().toLowerCase();
  const available = catalog.filter((entry) => !entry.params
    && !usedTargets.has(navigationTargetIdentity({ kind: "DESTINATION", destinationKey: entry.key }))
    && (!term || [entry.label, entry.description, entry.key, ...entry.keywords].some((value) => value.toLowerCase().includes(term))));
  const searchId = `${idPrefix}-search-${roomy ? "sheet" : "panel"}`;
  const linkReady = onAddPath ? Boolean(normalizeSiteHref(linkForm.href, typeof window !== "undefined" ? window.location.origin : undefined))
    : Boolean(linkForm.label.trim()) && isCustomHref(linkForm.href);

  const botButton = (destinationKey: "chat.bot" | "voice.bot", emoji: string, noun: string) => {
    const added = Boolean(selectedBot) && usedTargets.has(navigationTargetIdentity({ kind: "DESTINATION", destinationKey, params: { bot: selectedBot } }));
    return (
      <Button type="button" variant="secondary" size="lg" disabled={!selectedBot || added} onClick={() => onAddDestination(destinationKey, { bot: selectedBot }, `${noun} · ${botName(bots, selectedBot)}`, botEmoji(bots, selectedBot))}>
        <span className="text-reading" aria-hidden="true">{emoji}</span> {added ? `${noun} added` : noun}
      </Button>
    );
  };

  const addLink = () => {
    if (onAddPath) {
      const path = normalizeSiteHref(linkForm.href, window.location.origin);
      if (!path) return;
      onAddPath(path, linkForm.label.trim() || undefined);
    } else {
      const custom = customDestinationFrom(linkForm);
      if (!custom || !onAddCustom) return;
      onAddCustom(custom);
    }
    setLinkForm(EMPTY_LINK_FORM);
  };

  return (
    <div className={clsx("space-y-4", roomy && "mx-auto max-w-2xl")}>
      {placement}

      <SegmentedControl
        label="Destination type"
        value={mode}
        onChange={setMode}
        fill
        items={[
          { key: "pages", label: "Pages", icon: pagesIcon },
          { key: "bots", label: "Bots", icon: <Bot className="h-3.5 w-3.5" /> },
          { key: "link", label: "Link", icon: <Link2 className="h-3.5 w-3.5" /> },
        ]}
      />

      {mode === "pages" ? (
        <div>
          <label className="sr-only" htmlFor={searchId}>Search pages</label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
            <Input id={searchId} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search pages" className="pl-9" />
          </div>
          <div className={clsx("mt-2 space-y-1 overflow-y-auto overscroll-contain pr-1", roomy ? "max-h-[52dvh]" : "max-h-80")}>
            {available.map((destination) => (
              <button key={destination.key} type="button" onClick={() => onAddDestination(destination.key)} className="group flex min-h-12 w-full items-center gap-3 rounded-xl border border-transparent px-2.5 text-left transition hover:border-white/[0.08] hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] active:scale-[0.99]">
                {renderIcon(destination)}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium text-[var(--text-primary)]">{destination.label}</span>
                  <span className="block truncate text-caption text-[var(--text-muted)]">{destination.description}</span>
                </span>
                <Plus className="h-4 w-4 shrink-0 text-white/30 transition group-hover:text-cyan-200" />
              </button>
            ))}
            {available.length === 0 ? (
              <p className="rounded-xl border border-dashed border-[var(--border-default)] px-3 py-6 text-center text-body text-[var(--text-secondary)]">
                {term ? "No available pages match that search." : emptyText}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {mode === "bots" ? (
        <div className="space-y-4">
          <Field label="Bot" hint={botHint}>
            <BotSelect bots={bots} value={selectedBot} onChange={setSelectedBot} placeholder="Choose a bot…" ariaLabel="Bot" groupByKind size="md" className="min-h-11 w-full justify-between" />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            {botButton("chat.bot", "💬", "Chat")}
            {botButton("voice.bot", "🎙️", "Voice")}
          </div>
        </div>
      ) : null}

      {mode === "link" ? (
        <div className="space-y-3">
          {onSelectCustom && customDestinations?.length ? <div className="space-y-1" aria-label="Saved site links">
            {customDestinations.map((custom) => <button key={custom.id} type="button" onClick={() => onSelectCustom(custom.id)} className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-body text-white/75 transition hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-cyan-300">
              <Link2 className="h-4 w-4 shrink-0 text-cyan-200/70" /><span className="min-w-0 flex-1 truncate">{custom.label}</span><span className="max-w-32 truncate text-caption text-white/40">{custom.url ?? custom.path}</span>
            </button>)}
          </div> : null}
          <Field label={onAddPath ? "Label (optional)" : "Label"}><Input value={linkForm.label} onChange={(event) => setLinkForm({ ...linkForm, label: event.target.value })} placeholder={onAddPath ? "Use the page name" : "Grafana"} /></Field>
          <Field label="Path or URL" hint={onAddPath ? "Use a site path or a URL on this site." : "Use / for BawtHub pages or a full https:// URL."}><Input value={linkForm.href} onChange={(event) => setLinkForm({ ...linkForm, href: event.target.value })} placeholder={onAddPath ? "/tasks/all?status=REVIEW" : "/studio/media or https://…"} inputMode="url" /></Field>
          {!onAddPath ? <EmojiField label="Emoji" value={linkForm.emoji} onChange={(emoji) => setLinkForm({ ...linkForm, emoji })} /> : null}
          <Button type="button" variant="accent" size="lg" disabled={!linkReady} onClick={addLink} className="w-full">
            {!onAddPath && isExternalHref(linkForm.href) ? <ExternalLink className="h-4 w-4" /> : <Link2 className="h-4 w-4" />} Add link
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function EmojiField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <Field label={label}>
      <div className="flex items-center gap-2">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--surface-0)] text-subtitle" aria-hidden="true">{value || EMPTY_LINK_FORM.emoji}</div>
        <Input value={value} onChange={(event) => onChange(event.target.value)} aria-label={label} />
      </div>
    </Field>
  );
}

/** Editable URL/path of the selected item's custom destination. */
export function CustomTargetField({ custom, onPatch, className }: { custom: NavCustomDestination; onPatch: (patch: Partial<NavCustomDestination>) => void; className?: string }) {
  const external = custom.kind === "EXTERNAL";
  return (
    <Field label={external ? "External URL" : "Internal path"} className={className}>
      <Input value={(external ? custom.url : custom.path) ?? ""} onChange={(event) => onPatch(external ? { url: event.target.value } : { path: event.target.value })} inputMode="url" />
    </Field>
  );
}

export function EmptyInspector({ noun, hint }: { noun: string; hint: string }) {
  return (
    <div className="flex min-h-52 flex-col items-center justify-center rounded-xl border border-dashed border-white/15 px-5 text-center">
      <Pencil className="h-6 w-6 text-white/25" />
      <p className="mt-3 text-body font-medium text-[var(--text-primary)]">Select {noun}</p>
      <p className="mt-1 text-caption leading-relaxed text-[var(--text-secondary)]">{hint}</p>
    </div>
  );
}

export function WorkspacePanel({ title, eyebrow, className, children }: { title: string; eyebrow: string; className?: string; children: ReactNode }) {
  return (
    <aside className={clsx("min-w-0 overflow-hidden rounded-2xl border border-sky-200/[0.12] bg-[var(--surface-1)] shadow-[0_6px_18px_rgba(2,6,23,0.18)]", className)}>
      <div className="border-b border-white/[0.08] bg-white/[0.025] px-4 py-3">
        <p className="text-caption font-semibold uppercase tracking-[0.18em] text-cyan-200/55">{eyebrow}</p>
        <h3 className="mt-0.5 text-body font-semibold text-[var(--text-primary)]">{title}</h3>
      </div>
      <div className="p-3">{children}</div>
    </aside>
  );
}


export function ToggleRow({ checked, disabled, label, hint, icon, onChange }: { checked: boolean; disabled?: boolean; label: string; hint: string; icon?: ReactNode; onChange: (checked: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)} className="flex min-h-16 w-full items-center gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-0)] px-3 text-left transition hover:bg-[var(--surface-1)] disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
      <span className={clsx("flex h-9 w-9 shrink-0 items-center justify-center rounded-xl", checked ? "bg-cyan-400/10 text-cyan-200" : "bg-white/[0.04] text-white/40")}>{icon ?? (checked ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />)}</span>
      <span className="min-w-0 flex-1"><span className="block text-body font-medium text-[var(--text-primary)]">{label}</span><span className="block text-caption leading-snug text-[var(--text-muted)]">{hint}</span></span>
      <span className={clsx("relative h-6 w-11 shrink-0 rounded-full border transition-colors", checked ? "border-cyan-300/30 bg-cyan-400/25" : "border-white/15 bg-black/20")}><span className={clsx("absolute top-0.5 h-4.5 w-4.5 rounded-full bg-white shadow transition-transform", checked ? "translate-x-5" : "translate-x-0.5")} /></span>
    </button>
  );
}

export function Field({ label, hint, className, children }: { label: string; hint?: string; className?: string; children: ReactNode }) {
  return (
    <label className={clsx("block min-w-0", className)}>
      <span className="mb-1.5 block text-caption font-medium text-[var(--text-secondary)]">{label}</span>
      {children}
      {hint ? <span className="mt-1.5 block text-caption leading-relaxed text-[var(--text-muted)]">{hint}</span> : null}
    </label>
  );
}

export function IconButton({ label, disabled, onClick, danger = false, className, children }: { label: string; disabled?: boolean; onClick: () => void; danger?: boolean; className?: string; children: ReactNode }) {
  return (
    <Button type="button" variant="icon" size="lg" aria-label={label} title={label} disabled={disabled} onClick={onClick} className={clsx("h-11 w-11", danger && "text-red-200/70 hover:text-red-100", className)}>
      {children}
    </Button>
  );
}

export function Notice({ title, children }: { title: string; children: ReactNode }) {
  return <div className="mb-4 rounded-2xl border border-[var(--border-default)] bg-[var(--surface-1)] p-4 text-body text-[var(--text-secondary)]"><p className="font-semibold text-[var(--text-primary)]">{title}</p><div className="mt-1">{children}</div></div>;
}

export function SheetIcon({ danger = false, children }: { danger?: boolean; children: ReactNode }) {
  return <div className={clsx("flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border", danger ? "border-red-300/20 bg-red-400/10 text-red-200" : "border-cyan-300/20 bg-cyan-400/10 text-cyan-200")}>{children}</div>;
}
