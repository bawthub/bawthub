"use client";

import clsx from "clsx";
import { ArrowDown, ArrowUp, ChevronRight, EyeOff, LockKeyhole, Menu, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Badge, Button, FormSheet, Input, Select, Textarea } from "@/lib/ui";
import { resolveMainMenuGroup, resolveMainMenuItem } from "@/lib/navigation/main";
import {
  isMainMenuGroup,
  type MainMenuEntryConfig,
  type MainMenuGroupConfig,
  type MainMenuItemConfig,
  type NavCustomDestination,
  type NavigationPayload,
  type ResolvedMainMenuItem,
} from "@/lib/navigation/types";
import { useBots } from "@/lib/useBots";
import { Notice } from "@/lib/ui/Notice";
import {
  CustomTargetField,
  DeleteConfirmSheet,
  DraftBadge,
  EditorActionBar,
  EditorAlerts,
  EditorHeader,
  EditorWorkspace,
  EmptyInspector,
  Field,
  LibraryPanel,
  NavigationAccessNotice,
  PreviewSection,
  SheetIcon,
  ToggleRow,
} from "./editorKit";
import { customFor, customItem, destinationItem, useMenuDraft } from "./editorState";
import { navigationTargetIdentities } from "@/lib/navigation/targets";
import { IconField, NavigationIcon, ToneField } from "./menuAppearance";
import MenuGroupInspector from "./MenuGroupInspector";
import {
  addPlacementOptions,
  depthLabel,
  findEntry,
  flattenEntries,
  flattenLinks,
  insertEntry,
  isLockedEntry,
  moveEntryToParent,
  movePlacementOptions,
  patchEntry,
  removeEntry,
  reorderEntry,
  resolveAddPlacement,
  shownEntries,
  shownPlacements,
  ungroupEntry,
  type EntryRef,
} from "./menuTree";

type MobileSheet = "library" | "inspector" | null;
type LinkRef = EntryRef & { item: MainMenuItemConfig };
type GroupRef = EntryRef & { item: MainMenuGroupConfig };

export default function MenuNavigationEditor() {
  const editor = useMenuDraft("main");
  const { navigation, draft, setDraft, draftPayload } = editor;
  const { bots } = useBots();
  const [selectedId, setSelectedId] = useState<string | null>(() => navigation.data.main.items[0]?.id ?? null);
  const [targetParentId, setTargetParentId] = useState<string>("root");
  const [mobileSheet, setMobileSheet] = useState<MobileSheet>(null);
  const [deleteRequest, setDeleteRequest] = useState<{ id: string; label: string; group: boolean } | null>(null);

  const items = draft.main.items;
  const setItems = (update: (items: MainMenuEntryConfig[]) => MainMenuEntryConfig[]) => setDraft((current) => ({ ...current, main: { items: update(current.main.items) } }));
  const selected = findEntry(items, selectedId);
  const selectedGroup = selected && isMainMenuGroup(selected.item) ? selected as GroupRef : null;
  const selectedLink = selected && !isMainMenuGroup(selected.item) ? selected as LinkRef : null;
  const resolvedLink = selectedLink ? resolveMainMenuItem(selectedLink.item, draftPayload) : null;
  const resolvedGroup = selectedGroup ? resolveMainMenuGroup(selectedGroup.item, draftPayload) : null;
  const selectedView = resolvedLink ?? resolvedGroup;
  const selectedCustom = customFor(selectedLink?.item.target, draft.customDestinations);
  const locked = isLockedEntry(selected?.item);
  const isShown = (entry: MainMenuEntryConfig) => isMainMenuGroup(entry) || resolveMainMenuItem(entry, draftPayload) !== null;
  const shownItems = shownEntries(items, isShown);
  const usedTargets = useMemo(() => navigationTargetIdentities(flattenLinks(items)), [items]);
  const placement = resolveAddPlacement(items, targetParentId);

  const addEntry = (entry: MainMenuEntryConfig) => {
    setItems((current) => insertEntry(current, parentValue(resolveAddPlacement(current, targetParentId)), entry));
    setSelectedId(entry.id);
    setMobileSheet(null);
  };

  const addCustom = (custom: NavCustomDestination) => {
    editor.addCustom(custom);
    addEntry(customItem("menu", custom.id));
  };

  const confirmDelete = () => {
    if (!deleteRequest) return;
    setItems((current) => removeEntry(current, deleteRequest.id));
    if (selectedId === deleteRequest.id) setSelectedId(null);
    setDeleteRequest(null);
    setMobileSheet(null);
  };

  const ungroup = (id: string) => {
    const first = findEntry(items, id)?.item.children?.[0]?.id ?? null;
    setItems((current) => ungroupEntry(current, id));
    setSelectedId(first);
    setMobileSheet(null);
  };

  const discard = () => {
    editor.discard();
    setSelectedId(navigation.data.main.items[0]?.id ?? null);
    setMobileSheet(null);
    setDeleteRequest(null);
  };

  if (!navigation.data.canAdmin && !navigation.isLoading) return <NavigationAccessNotice />;

  const library = (roomy: boolean) => (
    <LibraryPanel
      catalog={navigation.data.catalog}
      usedTargets={usedTargets}
      bots={bots}
      onAddDestination={(key, params, label) => addEntry(destinationItem("menu", key, params, label))}
      onAddCustom={addCustom}
      renderIcon={(destination) => <NavigationIcon icon={destination.icon} tone={destination.tone} />}
      pagesIcon={<Menu className="h-3.5 w-3.5" />}
      idPrefix="menu-navigation"
      emptyText="Every page in the catalog is already in this menu."
      botHint="Create a direct Chat or Voice menu item."
      roomy={roomy}
      placement={(
        <div className="space-y-2">
          <Field label="Place under" hint="Top bar creates a primary navigation item. Picking a section adds the page to its menu.">
            <Select value={placement} onChange={setTargetParentId} options={shownPlacements(addPlacementOptions(items), shownItems)} className="w-full" />
          </Field>
        </div>
      )}
    />
  );
  const inspector = (roomy: boolean) => selectedGroup && resolvedGroup ? (
    <MenuGroupInspector
      selected={selectedGroup}
      resolved={resolvedGroup}
      locked={locked}
      parentOptions={shownPlacements(movePlacementOptions(items, selectedGroup.item.id), shownItems)}
      onPatch={(patch) => setItems((current) => patchEntry(current, selectedGroup.item.id, patch))}
      onMoveParent={(parent) => setItems((current) => moveEntryToParent(current, selectedGroup.item.id, parentValue(parent)))}
      onUngroup={() => ungroup(selectedGroup.item.id)}
      onDelete={() => setDeleteRequest({ id: selectedGroup.item.id, label: resolvedGroup.label, group: true })}
      roomy={roomy}
    />
  ) : (
    <InspectorPanel
      selected={selectedLink}
      resolved={resolvedLink}
      custom={selectedCustom}
      locked={locked}
      parentOptions={selectedLink ? shownPlacements(movePlacementOptions(items, selectedLink.item.id), shownItems) : []}
      onPatch={(patch) => selectedLink && setItems((current) => patchEntry(current, selectedLink.item.id, patch))}
      onPatchCustom={(patch) => selectedCustom && editor.patchCustom(selectedCustom.id, patch)}
      onMoveParent={(parent) => selectedLink && setItems((current) => moveEntryToParent(current, selectedLink.item.id, parentValue(parent)))}
      onDelete={() => selectedLink && resolvedLink && setDeleteRequest({ id: selectedLink.item.id, label: resolvedLink.label, group: false })}
      roomy={roomy}
    />
  );

  return (
    <div className="pb-20">
      <EditorHeader title="Top bar & menus" description="One hierarchy drives the top navigation, submenus, and Settings rail." badge={<DraftBadge dirty={editor.dirty} count={flattenEntries(shownItems).length} noun="items" />} />
      <div className="mb-4">
        <Notice tone="info" size="sm">
          Top-level items appear in the main bar. Their children become page submenus; a third level becomes a section rail such as Settings. A group gathers pages under one name at any level and opens as a list; it doesn’t add a level.
        </Notice>
      </div>
      <EditorAlerts editor={editor} />

      <EditorWorkspace wideInspector library={{ title: "Add destination", content: library(false) }} inspector={{ title: selectedGroup ? "Group settings" : "Item settings", content: inspector(false) }}>
        <PreviewSection label="Main menu structure" title="Menu structure" badge={<Badge tone="stale">3 link levels max</Badge>} hint="Select an item or group to edit it. Use the arrows to change order; groups don’t count as a level." editLabel="Edit item" canEdit={Boolean(selected)} onAdd={() => setMobileSheet("library")} onEdit={() => setMobileSheet("inspector")}>
          <div className="space-y-2 p-3 sm:p-4">
            {shownItems.map((item, index) => (
              <MenuTreeBranch
                key={item.id}
                item={item}
                index={index}
                siblingCount={shownItems.length}
                depth={1}
                level={1}
                payload={draftPayload}
                selectedId={selectedId}
                onSelect={setSelectedId}
                onEdit={(id) => { setSelectedId(id); setMobileSheet("inspector"); }}
                onMove={(id, direction) => setItems((current) => reorderEntry(current, id, direction, isShown))}
              />
            ))}
          </div>
        </PreviewSection>
      </EditorWorkspace>

      {mobileSheet === "library" ? (
        <FormSheet title="Add menu item" description="Choose where it belongs, then add a page, bot shortcut, link, or group." icon={<SheetIcon><Plus className="h-5 w-5" /></SheetIcon>} onClose={() => setMobileSheet(null)}>
          {library(true)}
        </FormSheet>
      ) : null}
      {mobileSheet === "inspector" && selected && selectedView ? (
        <FormSheet title={`Edit ${selectedView.label}`} description={selectedGroup ? `${depthLabel(selected.depth)} group` : depthLabel(selected.depth)} icon={<NavigationIcon icon={selectedView.icon} tone={selectedView.tone} className="h-10 w-10" />} onClose={() => setMobileSheet(null)}>
          {inspector(true)}
        </FormSheet>
      ) : null}
      {deleteRequest ? (
        <DeleteConfirmSheet
          label={deleteRequest.label}
          description={deleteRequest.group
            ? "The pages in this group are removed from this draft too. To keep them, use Ungroup instead. The underlying pages are not deleted."
            : "Its nested children are removed from this draft too. The underlying pages are not deleted."}
          menuName="Menu"
          onCancel={() => setDeleteRequest(null)}
          onConfirm={confirmDelete}
        />
      ) : null}

      <EditorActionBar editor={editor} onDiscard={discard} onSaved={() => setMobileSheet(null)} />
    </div>
  );
}

/**
 * One tree row and its children. `depth` is the link level (groups share their
 * parent's); `level` is the visual indent, which a group's members still get.
 */
function MenuTreeBranch({ item, index, siblingCount, depth, level, payload, selectedId, onSelect, onEdit, onMove }: {
  item: MainMenuEntryConfig;
  index: number;
  siblingCount: number;
  depth: number;
  level: number;
  payload: NavigationPayload;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onEdit: (id: string) => void;
  onMove: (id: string, direction: -1 | 1) => void;
}) {
  const group = isMainMenuGroup(item);
  const resolved = group ? resolveMainMenuGroup(item, payload) : resolveMainMenuItem(item, payload);
  if (!resolved) return null;
  const selected = selectedId === item.id;
  const locked = isLockedEntry(item);
  const children = item.children ?? [];
  const subtitle = group
    ? `${depthLabel(depth)} group · ${children.length === 1 ? "1 page" : `${children.length} pages`}`
    : `${depthLabel(depth)} · ${(resolved as ResolvedMainMenuItem).href}`;

  return (
    <div className={clsx(level === 1 && "overflow-hidden rounded-xl border border-sky-200/[0.14] bg-slate-950/25")}>
      <div className={clsx("flex min-h-14 items-center gap-2 px-2 py-1.5 transition", level > 1 && "ml-3 border-l border-white/[0.09]", selected ? "bg-sky-400/[0.055]" : "hover:bg-white/[0.025]", item.hidden && "opacity-55")} style={level > 1 ? { paddingLeft: `${(level - 1) * 12}px` } : undefined}>
        <button type="button" onClick={() => onSelect(item.id)} aria-pressed={selected} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
          <NavigationIcon icon={resolved.icon} tone={resolved.tone} className={clsx("h-9 w-9", group && "border-dashed")} />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="truncate text-body font-medium text-[var(--text-primary)]">{resolved.label}</span>
              {/* Narrow screens: the dashed icon and "group" subtitle carry it, so the name keeps the room. */}
              {group ? <Badge tone="stale" className="hidden shrink-0 sm:inline-flex">Group</Badge> : null}
              {locked ? <LockKeyhole className="h-3 w-3 shrink-0 text-teal-200/60" aria-label={group ? "Holds a required item" : "Required item"} /> : null}
              {item.hidden ? <EyeOff className="h-3 w-3 shrink-0 text-white/35" aria-label="Hidden" /> : null}
            </span>
            <span className="block truncate text-caption text-[var(--text-muted)]">{subtitle}</span>
          </span>
          {!group && children.length ? <Badge tone="stale">{children.length}</Badge> : null}
        </button>
        <div className="flex shrink-0 items-center gap-1">
          <TreeAction label={`Move ${resolved.label} up`} disabled={index === 0} onClick={() => onMove(item.id, -1)}><ArrowUp className="h-3.5 w-3.5" /></TreeAction>
          <TreeAction label={`Move ${resolved.label} down`} disabled={index === siblingCount - 1} onClick={() => onMove(item.id, 1)}><ArrowDown className="h-3.5 w-3.5" /></TreeAction>
          <TreeAction label={`Edit ${resolved.label}`} onClick={() => onEdit(item.id)} className="2xl:hidden"><Pencil className="h-3.5 w-3.5" /></TreeAction>
        </div>
      </div>
      {children.map((child, childIndex) => (
        <MenuTreeBranch key={child.id} item={child} index={childIndex} siblingCount={children.length} depth={group ? depth : depth + 1} level={level + 1} payload={payload} selectedId={selectedId} onSelect={onSelect} onEdit={onEdit} onMove={onMove} />
      ))}
    </div>
  );
}

function TreeAction({ label, disabled, onClick, className, children }: { label: string; disabled?: boolean; onClick: () => void; className?: string; children: ReactNode }) {
  return <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick} className={clsx("flex h-11 w-11 items-center justify-center rounded-lg text-white/45 transition hover:bg-white/[0.05] hover:text-white disabled:cursor-not-allowed disabled:opacity-25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]", className)}>{children}</button>;
}

function InspectorPanel({ selected, resolved, custom, locked, parentOptions, onPatch, onPatchCustom, onMoveParent, onDelete, roomy = false }: {
  selected: LinkRef | null;
  resolved: ResolvedMainMenuItem | null;
  custom: NavCustomDestination | null;
  locked: boolean;
  parentOptions: Array<{ value: string; label: string }>;
  onPatch: (patch: Partial<MainMenuItemConfig>) => void;
  onPatchCustom: (patch: Partial<NavCustomDestination>) => void;
  onMoveParent: (parentId: string) => void;
  onDelete: () => void;
  roomy?: boolean;
}) {
  if (!selected || !resolved) return <EmptyInspector noun="an item" hint="Change its label, icon, color, placement, or visibility." />;

  const item = selected.item;
  const currentParent = selected.parentId ?? "root";
  // A top-level section's pages, groups flattened; hidden pages can't be a shortcut.
  const shortcutPages = resolved.children
    .flatMap((entry) => entry.kind === "LINK" ? [entry] : entry.children)
    .filter((page) => !page.external);

  return (
    <div className={clsx("space-y-5", roomy && "mx-auto max-w-2xl")}>
      <div className="relative overflow-hidden rounded-xl border border-white/[0.1] bg-slate-950/60 p-4">
        <div className="relative flex items-center gap-3">
          <NavigationIcon icon={resolved.icon} tone={resolved.tone} className="h-14 w-14" iconClassName="h-6 w-6" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2"><p className="truncate text-reading font-semibold text-[var(--text-primary)]">{resolved.label}</p>{locked ? <Badge tone="good">Required</Badge> : null}</div>
            <p className="mt-0.5 truncate text-caption text-[var(--text-muted)]">{resolved.href}</p>
          </div>
        </div>
      </div>

      <div className={clsx("grid grid-cols-1 gap-3", roomy && "sm:grid-cols-2")}>
        <Field label="Label"><Input value={item.label ?? resolved.label} onChange={(event) => onPatch({ label: event.target.value })} /></Field>
        <Field label="Placement" hint="Moving an item also moves its children. Pick a group to put it in one."><Select value={currentParent} onChange={onMoveParent} options={parentOptions} className="w-full" /></Field>
        <Field label="Description" className={roomy ? "sm:col-span-2" : undefined}><Textarea value={item.description ?? resolved.description} onChange={(event) => onPatch({ description: event.target.value })} autoGrow minRows={2} maxRows={4} /></Field>
        {!selected.parentId && shortcutPages.length > 0 ? (
          <Field label="Shortcut" hint="Where press and hold (touch) and a click on this top-bar item go. A tap on touch opens its pages.">
            <Select
              value={shortcutPages.some((page) => page.id === item.shortcutId) ? item.shortcutId! : ""}
              onChange={(value) => onPatch({ shortcutId: value || undefined })}
              options={[{ value: "", label: `${resolved.label} (its own page)` }, ...shortcutPages.map((page) => ({ value: page.id, label: page.label }))]}
              className="w-full"
            />
          </Field>
        ) : null}
        {custom ? <CustomTargetField custom={custom} onPatch={onPatchCustom} className={roomy ? "sm:col-span-2" : undefined} /> : null}
      </div>

      <ToneField value={resolved.tone} onChange={(tone) => onPatch({ tone })} />
      <IconField value={resolved.icon} onChange={(icon) => onPatch({ icon })} />

      <div className={clsx("grid gap-2", roomy ? "sm:grid-cols-2" : "grid-cols-1")}>
        <ToggleRow checked={!item.hidden} disabled={locked} label="Visible" hint={locked ? "Navigation settings must stay reachable." : "Show this item in its navigation surface."} onChange={(visible) => onPatch({ hidden: !visible })} />
        <ToggleRow checked={Boolean(item.matchExact)} label="Exact route" hint="Highlight only on this exact path." icon={<ChevronRight className="h-4 w-4" />} onChange={(matchExact) => onPatch({ matchExact })} />
      </div>

      <Field label="Active path" hint="Advanced: controls which route highlights this item.">
        <Input value={item.activePath ?? resolved.href} onChange={(event) => onPatch({ activePath: event.target.value })} placeholder="/ops" />
      </Field>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 2xl:grid-cols-1">
        <Button type="button" variant="ghost" size="lg" onClick={() => onPatch({ label: undefined, description: undefined, icon: undefined, tone: undefined })} className="w-full"><RotateCcw className="h-4 w-4" /> Reset appearance</Button>
        <Button type="button" variant="ghost" size="lg" disabled={locked} onClick={onDelete} className="w-full text-red-200/70 hover:text-red-100"><Trash2 className="h-4 w-4" /> Remove item</Button>
      </div>
    </div>
  );
}

function parentValue(value: string): string | null {
  return value === "root" ? null : value;
}
