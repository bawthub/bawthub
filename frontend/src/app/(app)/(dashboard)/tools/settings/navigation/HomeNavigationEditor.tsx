"use client";

import { DndContext, closestCenter, useDroppable, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import clsx from "clsx";
import { ArrowDown, ArrowUp, GripVertical, LayoutGrid, Pencil, Plus, RotateCcw, Settings2, Trash2 } from "lucide-react";
import { useMemo, useState, type CSSProperties } from "react";
import HomeNavTileCard from "@/app/(app)/(dashboard)/HomeNavTileCard";
import { Badge, Button, FormSheet, Input, Select, Textarea } from "@/lib/ui";
import { launcherColumns, resolveHomeTile } from "@/lib/navigation/home";
import { launcherStyleFor } from "@/lib/navigation/styles";
import type { HomeRowConfig, HomeTileConfig, NavCustomDestination, NavigationPayload, ResolvedHomeTile } from "@/lib/navigation/types";
import { useBots } from "@/lib/useBots";
import { HOME_WIDGETS, useHomeWidgets } from "@/lib/homeWidgets";
import ImpactNotice from "../_components/ImpactNotice";
import SectionHeader from "../_components/SectionHeader";
import {
  DeleteConfirmSheet,
  DraftBadge,
  EditorActionBar,
  EditorAlerts,
  EditorHeader,
  EditorWorkspace,
  EmojiField,
  EmptyInspector,
  Field,
  IconButton,
  LibraryPanel,
  NavigationAccessNotice,
  PreviewSection,
  SheetIcon,
  ToggleRow,
} from "./editorKit";
import { customItem, destinationItem, uniqueId, useEditorSensors, useMenuDraft } from "./editorState";
import { navigationTargetIdentities } from "@/lib/navigation/targets";
import { moveTile, resolveTargetRowId } from "./homeRows";
import "@/app/(app)/(dashboard)/home-clock.css";

type RowStyle = CSSProperties & { "--home-columns": number };
type MobileSheet = "library" | "inspector" | null;
type DeleteRequest =
  | { kind: "row"; rowId: string; label: string; itemCount: number }
  | { kind: "tile"; rowId: string; tileId: string; label: string };

export default function HomeNavigationEditor({ embedded = false }: { embedded?: boolean }) {
  const editor = useMenuDraft("home");
  const { navigation, draft, setDraft, draftPayload } = editor;
  const { bots } = useBots();
  const [selectedTileId, setSelectedTileId] = useState<string | null>(null);
  const [targetRowId, setTargetRowId] = useState<string>(() => navigation.data.home.rows[0]?.id ?? "home-primary");
  const [mobileSheet, setMobileSheet] = useState<MobileSheet>(null);
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [deleteRequest, setDeleteRequest] = useState<DeleteRequest | null>(null);
  const sensors = useEditorSensors();
  const homeWidgets = useHomeWidgets();

  const rows = draft.home.rows;
  const setRows = (update: (rows: HomeRowConfig[]) => HomeRowConfig[]) => setDraft((current) => ({ ...current, home: { rows: update(current.home.rows) } }));
  const patchRow = (rowId: string, patch: Partial<HomeRowConfig>) => setRows((current) => current.map((row) => row.id === rowId ? { ...row, ...patch } : row));
  const mapRowItems = (rowId: string, update: (items: HomeTileConfig[]) => HomeTileConfig[]) => setRows((current) => current.map((row) => row.id === rowId ? { ...row, items: update(row.items) } : row));

  const selected = findTile(rows, selectedTileId);
  const resolvedSelected = selected ? resolveHomeTile(selected.tile, draftPayload) : null;
  const editingRow = rows.find((row) => row.id === editingRowId) ?? null;
  const usedTargets = useMemo(() => navigationTargetIdentities(rows.flatMap((row) => row.items)), [rows]);
  const tileCount = rows.reduce((total, row) => total + row.items.length, 0);

  const addTile = (tile: HomeTileConfig) => {
    setRows((current) => {
      const rowId = resolveTargetRowId(current, targetRowId);
      return current.map((row) => row.id === rowId ? { ...row, items: [...row.items, tile] } : row);
    });
    setSelectedTileId(tile.id);
    setMobileSheet(null);
  };

  const addCustom = (custom: NavCustomDestination) => {
    editor.addCustom(custom);
    addTile(customItem("tile", custom.id));
  };

  const replaceSelected = (update: (tile: HomeTileConfig) => HomeTileConfig) => {
    if (selected) mapRowItems(selected.rowId, (items) => items.map((item) => item.id === selected.tile.id ? update(item) : item));
  };

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) setRows((current) => moveTile(current, String(active.id), String(over.id)));
  };

  const addRow = () => {
    const row: HomeRowConfig = { id: uniqueId("row"), label: `Row ${rows.length + 1}`, columns: 4, tileSize: "standard", items: [] };
    setRows((current) => [...current, row]);
    setTargetRowId(row.id);
    setEditingRowId(row.id);
  };

  const confirmDelete = () => {
    if (!deleteRequest) return;
    if (deleteRequest.kind === "row") {
      setRows((current) => current.filter((row) => row.id !== deleteRequest.rowId));
      setTargetRowId((current) => current === deleteRequest.rowId
        ? rows.find((row) => row.id !== deleteRequest.rowId)?.id ?? ""
        : current);
      if (selected?.rowId === deleteRequest.rowId) setSelectedTileId(null);
    } else {
      mapRowItems(deleteRequest.rowId, (items) => items.filter((item) => item.id !== deleteRequest.tileId));
      if (selectedTileId === deleteRequest.tileId) setSelectedTileId(null);
    }
    setDeleteRequest(null);
  };

  const discard = () => {
    editor.discard();
    setSelectedTileId(null);
    setMobileSheet(null);
    setDeleteRequest(null);
  };

  if (!navigation.data.canAdmin && !navigation.isLoading) return <NavigationAccessNotice />;

  const badge = <DraftBadge dirty={editor.dirty} count={tileCount} noun="tiles" />;
  const library = (roomy: boolean) => (
    <LibraryPanel
      catalog={navigation.data.catalog}
      usedTargets={usedTargets}
      bots={bots}
      onAddDestination={(key, params, label, emoji) => addTile(destinationItem("tile", key, params, label, emoji))}
      onAddCustom={addCustom}
      renderIcon={(destination) => <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/[0.04] text-subtitle" aria-hidden="true">{destination.emoji}</span>}
      pagesIcon={<LayoutGrid className="h-3.5 w-3.5" />}
      idPrefix="navigation"
      emptyText="Every available page is already on Home."
      botHint="Create a shortcut straight to one bot."
      roomy={roomy}
      placement={(
        <Field label="Add to row" hint="New tiles land at the end of this row.">
          <Select value={resolveTargetRowId(rows, targetRowId) ?? ""} onChange={setTargetRowId} options={rows.map((row) => ({ value: row.id, label: row.label }))} className="w-full" />
        </Field>
      )}
    />
  );
  const inspector = (roomy: boolean) => (
    <InspectorPanel
      selected={selected}
      resolved={resolvedSelected}
      styles={navigation.data.launcherStyles}
      onPatch={(patch) => replaceSelected((tile) => ({ ...tile, ...patch }))}
      onReset={() => replaceSelected((tile) => ({ id: tile.id, target: tile.target }))}
      roomy={roomy}
    />
  );

  return (
    <div className="pb-20">
      {embedded
        ? <EditorHeader title="Home launcher" description="Arrange the emoji tiles shown on Home." badge={badge} />
        : <SectionHeader title="Home navigation" description="Shape the launcher with pages, bot shortcuts, and links. Save when the preview feels right." rightSlot={badge} />}

      <div className="mb-4">
        <ImpactNotice tone="info">
          This preview uses the same tiles and responsive layout as Home. On phones, rows automatically collapse to two columns.
        </ImpactNotice>
      </div>
      <EditorAlerts editor={editor} />

      <EditorWorkspace library={{ title: "Add to Home", content: library(false) }} inspector={{ title: "Tile settings", content: inspector(false) }}>
        <PreviewSection
          label="Home launcher preview"
          title="Home preview"
          badge={<Badge tone="stale">{rows.length} {rows.length === 1 ? "row" : "rows"}</Badge>}
          hint="Drag by the handles to reorder. Tap a tile to select it."
          editLabel="Edit tile"
          canEdit={Boolean(selected)}
          onAdd={() => setMobileSheet("library")}
          onEdit={() => setMobileSheet("inspector")}
          extraAction={{ label: "Add row", shortLabel: "Row", icon: <LayoutGrid className="h-3.5 w-3.5" />, onClick: addRow }}
        >
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <div className="space-y-4 p-3 sm:p-4">
              {rows.map((row, rowIndex) => (
                <HomeEditorRow
                  key={row.id}
                  row={row}
                  rowIndex={rowIndex}
                  rowCount={rows.length}
                  payload={draftPayload}
                  selectedTileId={selectedTileId}
                  onSelectTile={setSelectedTileId}
                  onOpenTile={(id) => {
                    setSelectedTileId(id);
                    setMobileSheet("inspector");
                  }}
                  onOpenSettings={() => setEditingRowId(row.id)}
                  onPatchRow={(patch) => patchRow(row.id, patch)}
                  onMoveRow={(direction) => setRows((current) => moveRow(current, rowIndex, direction))}
                  onDeleteRow={() => setDeleteRequest({ kind: "row", rowId: row.id, label: row.label, itemCount: row.items.length })}
                  onDeleteTile={(tileId, label) => setDeleteRequest({ kind: "tile", rowId: row.id, tileId, label })}
                />
              ))}
            </div>
          </DndContext>
        </PreviewSection>
      </EditorWorkspace>

      <section aria-labelledby="home-sections-title" className="@container mt-6">
        <h3 id="home-sections-title" className="text-reading font-semibold text-[var(--text-primary)]">Home sections</h3>
        <p className="mt-1 text-caption text-[var(--text-muted)]">Show or hide each section below the launcher. Applies immediately; no Save needed.</p>
        <div className="mt-3 grid gap-2 @[36rem]:grid-cols-2">
          {HOME_WIDGETS.map((widget) => (
            <ToggleRow
              key={widget.id}
              checked={homeWidgets.isOn(widget.id)}
              label={widget.label}
              hint={widget.description}
              onChange={(on) => homeWidgets.setOn(widget.id, on)}
            />
          ))}
        </div>
      </section>

      {mobileSheet === "library" ? (
        <FormSheet title="Add to Home" description="Choose the destination and row. The new tile appears in the preview immediately." icon={<SheetIcon><Plus className="h-5 w-5" /></SheetIcon>} onClose={() => setMobileSheet(null)}>
          {library(true)}
        </FormSheet>
      ) : null}

      {mobileSheet === "inspector" && selected && resolvedSelected ? (
        <FormSheet
          title={`Edit ${resolvedSelected.label}`}
          description={resolvedSelected.href}
          icon={<div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] text-heading">{resolvedSelected.emoji}</div>}
          onClose={() => setMobileSheet(null)}
        >
          {inspector(true)}
        </FormSheet>
      ) : null}

      {editingRow ? (
        <FormSheet
          title={`Edit ${editingRow.label}`}
          description="Row settings affect the desktop layout. Phones always use a comfortable two-column grid."
          icon={<div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-300/20 bg-sky-400/10 text-sky-200"><LayoutGrid className="h-5 w-5" /></div>}
          onClose={() => setEditingRowId(null)}
        >
          <RowSettingsPanel row={editingRow} onPatch={(patch) => patchRow(editingRow.id, patch)} />
        </FormSheet>
      ) : null}

      {deleteRequest ? (
        <DeleteConfirmSheet
          label={deleteRequest.label}
          description={deleteRequest.kind === "row"
            ? `This removes the row and ${deleteRequest.itemCount} ${deleteRequest.itemCount === 1 ? "tile" : "tiles"} from the draft.`
            : "This removes the tile from the Home draft. The destination itself is not deleted."}
          menuName="Home"
          onCancel={() => setDeleteRequest(null)}
          onConfirm={confirmDelete}
        />
      ) : null}

      <EditorActionBar editor={editor} onDiscard={discard} onSaved={() => setMobileSheet(null)} />
    </div>
  );
}

function HomeEditorRow({
  row, rowIndex, rowCount, payload, selectedTileId, onSelectTile, onOpenTile, onOpenSettings,
  onPatchRow, onMoveRow, onDeleteRow, onDeleteTile,
}: {
  row: HomeRowConfig;
  rowIndex: number;
  rowCount: number;
  payload: NavigationPayload;
  selectedTileId: string | null;
  onSelectTile: (id: string) => void;
  onOpenTile: (id: string) => void;
  onOpenSettings: () => void;
  onPatchRow: (patch: Partial<HomeRowConfig>) => void;
  onMoveRow: (direction: -1 | 1) => void;
  onDeleteRow: () => void;
  onDeleteTile: (id: string, label: string) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `row:${row.id}` });
  const tiles = row.items
    .map((item) => ({ item, resolved: resolveHomeTile(item, payload) }))
    .filter((entry): entry is { item: HomeTileConfig; resolved: ResolvedHomeTile } => Boolean(entry.resolved));
  const columnOptions = [1, 2, 3, 4].map((columns) => ({ value: String(columns), label: String(columns) }));
  const sizeOptions = [
    { value: "standard", label: "Standard" },
    { value: "compact", label: "Compact" },
  ];

  return (
    <section ref={setNodeRef} className={clsx("home-launcher-shell overflow-hidden rounded-xl border border-sky-200/[0.14] bg-slate-950/25 transition-colors", isOver && "bg-sky-400/[0.055]")}>
      <div className="border-b border-white/[0.07] bg-white/[0.025] p-3">
        <div className="md:hidden">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="truncate text-body font-semibold text-[var(--text-primary)]">{row.label}</h3>
              <p className="mt-0.5 text-caption text-[var(--text-muted)]">{row.items.length} {row.items.length === 1 ? "tile" : "tiles"} · {row.columns} desktop columns · {row.tileSize}</p>
            </div>
            <IconButton label={`Edit ${row.label} settings`} onClick={onOpenSettings}><Settings2 className="h-4 w-4" /></IconButton>
          </div>
          {rowCount > 1 ? (
            <div className="mt-2 grid grid-cols-3 gap-2">
              <Button type="button" variant="ghost" size="md" disabled={rowIndex === 0} onClick={() => onMoveRow(-1)} className="min-h-11 px-2"><ArrowUp className="h-4 w-4" /> Up</Button>
              <Button type="button" variant="ghost" size="md" disabled={rowIndex === rowCount - 1} onClick={() => onMoveRow(1)} className="min-h-11 px-2"><ArrowDown className="h-4 w-4" /> Down</Button>
              <Button type="button" variant="ghost" size="md" onClick={onDeleteRow} className="min-h-11 px-2 text-red-200/70 hover:text-red-100"><Trash2 className="h-4 w-4" /> Delete</Button>
            </div>
          ) : null}
        </div>

        <div className="hidden grid-cols-[minmax(150px,1fr)_92px_130px_auto] items-end gap-2 md:grid">
          <Field label="Row name"><Input value={row.label} onChange={(event) => onPatchRow({ label: event.target.value })} /></Field>
          <Field label="Columns"><Select value={String(row.columns)} onChange={(value) => onPatchRow({ columns: Number(value) as HomeRowConfig["columns"] })} options={columnOptions} className="w-full" /></Field>
          <Field label="Tile size"><Select value={row.tileSize} onChange={(value) => onPatchRow({ tileSize: value as HomeRowConfig["tileSize"] })} options={sizeOptions} className="w-full" /></Field>
          {rowCount > 1 ? (
            <div className="flex gap-1 pb-0.5">
              <IconButton label="Move row up" disabled={rowIndex === 0} onClick={() => onMoveRow(-1)}><ArrowUp className="h-4 w-4" /></IconButton>
              <IconButton label="Move row down" disabled={rowIndex === rowCount - 1} onClick={() => onMoveRow(1)}><ArrowDown className="h-4 w-4" /></IconButton>
              <IconButton label="Delete row" onClick={onDeleteRow} danger><Trash2 className="h-4 w-4" /></IconButton>
            </div>
          ) : null}
        </div>
      </div>

      <SortableContext items={row.items.map((item) => item.id)} strategy={rectSortingStrategy}>
        <div className="home-launcher p-3 sm:p-4" data-columns={launcherColumns(row.columns, tiles.map((t) => t.resolved))} data-tile-size={row.tileSize} style={{ "--home-columns": row.columns } as RowStyle}>
          {tiles.map(({ item, resolved }) => (
            <SortableTile
              key={item.id}
              item={item}
              resolved={resolved}
              compact={row.tileSize === "compact"}
              selected={item.id === selectedTileId}
              onSelect={() => onSelectTile(item.id)}
              onOpen={() => onOpenTile(item.id)}
              onDelete={() => onDeleteTile(item.id, resolved.label)}
            />
          ))}
          {row.items.length === 0 ? (
            <button type="button" onClick={onOpenSettings} className="col-span-full flex min-h-28 w-full flex-col items-center justify-center rounded-xl border border-dashed border-white/15 text-body text-[var(--text-secondary)] transition hover:border-cyan-300/25 hover:bg-cyan-400/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
              <LayoutGrid className="mb-2 h-5 w-5 text-white/30" />
              Empty row
              <span className="mt-1 text-caption text-[var(--text-muted)]">Add a tile from the library</span>
            </button>
          ) : null}
        </div>
      </SortableContext>
    </section>
  );
}

function SortableTile({ item, resolved, compact, selected, onSelect, onOpen, onDelete }: {
  item: HomeTileConfig;
  resolved: ResolvedHomeTile;
  compact: boolean;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={clsx("relative min-w-0", resolved.wide && "home-launcher__item--wide", isDragging && "z-20 opacity-60")}>
      <HomeNavTileCard mode="edit" tile={resolved} compact={compact} selected={selected} onSelect={onSelect} />
      <button type="button" aria-label={`Move ${resolved.label}`} {...attributes} {...listeners} className="absolute left-1 top-1 flex h-11 w-11 touch-none items-center justify-center rounded-xl border border-white/[0.08] bg-slate-950/80 text-white/55 transition hover:bg-slate-900 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]">
        <GripVertical className="h-4 w-4" />
      </button>
      <button type="button" aria-label={`Remove ${resolved.label}`} onClick={onDelete} className="absolute right-1 top-1 flex h-11 w-11 items-center justify-center rounded-xl border border-white/[0.08] bg-slate-950/80 text-white/50 transition hover:bg-red-950/70 hover:text-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300/50">
        <Trash2 className="h-4 w-4" />
      </button>
      {selected ? (
        <button type="button" onClick={onOpen} className="absolute bottom-2 left-1/2 inline-flex min-h-9 -translate-x-1/2 items-center gap-1.5 rounded-full border border-cyan-200/20 bg-slate-950/90 px-3 text-caption font-medium text-cyan-100 shadow-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] 2xl:hidden">
          <Pencil className="h-3 w-3" /> Edit
        </button>
      ) : null}
    </div>
  );
}

function InspectorPanel({ selected, resolved, styles, onPatch, onReset, roomy = false }: {
  selected: ReturnType<typeof findTile>;
  resolved: ResolvedHomeTile | null;
  styles: NavigationPayload["launcherStyles"];
  onPatch: (patch: Partial<HomeTileConfig>) => void;
  onReset: () => void;
  roomy?: boolean;
}) {
  if (!selected || !resolved) return <EmptyInspector noun="a tile" hint="Change its Home-specific label, emoji, color, or width." />;

  const activeStyle = selected.tile.launcherStyle ?? resolved.launcherStyle;
  const previewStyle = launcherStyleFor(activeStyle);

  return (
    <div className={clsx("space-y-4", roomy && "mx-auto max-w-2xl")}>
      <div className="relative overflow-hidden rounded-xl border border-white/[0.1] bg-slate-950/60 p-4">
        <div className={clsx("absolute inset-0 bg-gradient-to-br opacity-[0.08]", previewStyle.gradient)} />
        <div className="relative flex items-center gap-3">
          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-black/15 text-4xl" aria-hidden="true">{resolved.emoji}</div>
          <div className="min-w-0">
            <p className="truncate text-reading font-semibold text-[var(--text-primary)]">{resolved.label}</p>
            <p className="mt-0.5 truncate text-caption text-[var(--text-muted)]">{resolved.href}</p>
          </div>
        </div>
      </div>

      <div className={clsx("grid grid-cols-1 gap-3", roomy && "sm:grid-cols-2")}>
        <Field label="Label">
          <Input value={selected.tile.label ?? resolved.label} onChange={(event) => onPatch({ label: event.target.value })} />
        </Field>
        <EmojiField label="Emoji" value={selected.tile.emoji ?? resolved.emoji} onChange={(emoji) => onPatch({ emoji })} />
        <Field label="Description" className={roomy ? "sm:col-span-2" : undefined}>
          <Textarea value={selected.tile.description ?? resolved.description} onChange={(event) => onPatch({ description: event.target.value })} autoGrow minRows={2} maxRows={5} />
        </Field>
      </div>

      <fieldset>
        <legend className="text-caption font-medium text-[var(--text-secondary)]">Launcher color</legend>
        <div className={clsx("mt-2 grid gap-2", roomy ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2")}>
          {styles.map((style) => {
            const palette = launcherStyleFor(style.key);
            const active = style.key === activeStyle;
            return (
              <button
                key={style.key}
                type="button"
                aria-pressed={active}
                onClick={() => onPatch({ launcherStyle: style.key })}
                className={clsx(
                  "group relative min-h-14 overflow-hidden rounded-xl border px-3 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] active:scale-[0.98]",
                  active ? "border-cyan-200/25 bg-sky-400/[0.055]" : "border-white/[0.08] bg-white/[0.025] hover:bg-white/[0.05]",
                )}
              >
                <span className={clsx("absolute inset-0 bg-gradient-to-br opacity-[0.14] transition group-hover:opacity-20", palette.gradient)} />
                <span className="relative block text-caption font-medium text-white/85">{style.label}</span>
                <span className="relative mt-1 flex gap-1" aria-hidden="true">
                  <span className={clsx("h-1.5 flex-1 rounded-full bg-gradient-to-r", palette.gradient)} />
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>

      <ToggleRow checked={Boolean(selected.tile.wide)} label="Wide tile" hint="Span two columns when the row has room." icon={<LayoutGrid className="h-4 w-4" />} onChange={(wide) => onPatch({ wide })} />

      <Button type="button" variant="ghost" size="lg" onClick={onReset} className="w-full">
        <RotateCcw className="h-4 w-4" /> Reset tile overrides
      </Button>
    </div>
  );
}

function RowSettingsPanel({ row, onPatch }: { row: HomeRowConfig; onPatch: (patch: Partial<HomeRowConfig>) => void }) {
  const columnOptions = [1, 2, 3, 4].map((columns) => ({ value: String(columns), label: `${columns} ${columns === 1 ? "column" : "columns"}` }));
  const sizeOptions = [
    { value: "standard", label: "Standard tiles" },
    { value: "compact", label: "Compact tiles" },
  ];
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <Field label="Row name"><Input value={row.label} onChange={(event) => onPatch({ label: event.target.value })} /></Field>
      <Field label="Desktop columns" hint="Phones automatically use two columns so every tile remains tappable.">
        <Select value={String(row.columns)} onChange={(value) => onPatch({ columns: Number(value) as HomeRowConfig["columns"] })} options={columnOptions} className="w-full" />
      </Field>
      <Field label="Tile size">
        <Select value={row.tileSize} onChange={(value) => onPatch({ tileSize: value as HomeRowConfig["tileSize"] })} options={sizeOptions} className="w-full" />
      </Field>
    </div>
  );
}

function findTile(rows: HomeRowConfig[], tileId: string | null): { rowId: string; tile: HomeTileConfig } | null {
  if (!tileId) return null;
  for (const row of rows) {
    const tile = row.items.find((item) => item.id === tileId);
    if (tile) return { rowId: row.id, tile };
  }
  return null;
}

function moveRow(rows: HomeRowConfig[], index: number, direction: -1 | 1): HomeRowConfig[] {
  const target = index + direction;
  if (target < 0 || target >= rows.length) return rows;
  const next = [...rows];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}
