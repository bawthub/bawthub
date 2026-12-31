"use client";

/**
 * AllTasksTable — the All Tasks page as an AG Grid table, for wide screens.
 * AllTasksGrid loads it only there: AG Grid is over a megabyte.
 *
 * Real datagrid mechanics come from AG Grid Community (v35): column resize,
 * drag-reorder, pin, multi-sort, per-column filter, and show/hide. Column
 * layout (order / width / visibility / pinning / sort) is persisted to
 * localStorage so the user's chosen view sticks.
 *
 * Cell renderers reuse the app's existing visual language (status pill, bot
 * avatar + derived palette, priority + project badges) so the grid stays
 * consistent with the rest of the UI.
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  AllCommunityModule,
  ModuleRegistry,
  themeQuartz,
  type ColDef,
  type GridApi,
  type GridReadyEvent,
  type ICellRendererParams,
  type ValueGetterParams,
} from "ag-grid-community";
import { AgGridReact } from "ag-grid-react";
import type { TaskStatus, TaskPriority } from "@/app/tasks/api";
import type { BotRecord } from "@/lib/useBots";
import type { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import TaskStatusIcon, { taskStatusLabel } from "./TaskStatusIcon";
import { STATUS_BADGE_STYLES, STATUS_ORDER } from "@/app/tasks/taskStatus";
import { PRIORITY_META } from "@/app/tasks/taskPriority";
import { TaskLabels } from "@/app/tasks/TaskLabels";
import type { AllTasksRow } from "./useTasksGrid";
import { compareTaskIds } from "./taskIdSort";
import { useAllTasksView } from "../all/allTasksView";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

ModuleRegistry.registerModules([AllCommunityModule]);

/** Sort by the shared order, not the word: lib/taskStatuses. */
export const compareStatus = (a: TaskStatus, b: TaskStatus) => STATUS_ORDER[a] - STATUS_ORDER[b];
export const comparePriority = (a: TaskPriority, b: TaskPriority) => PRIORITY_META[a].order - PRIORITY_META[b].order;

interface GridContext {
  botBySlug: Map<string, BotRecord>;
  colorMap: ReturnType<typeof useBotColors>;
  openTask: (id: string) => void;
}

function relTime(v?: string | null): string {
  if (!v) return "";
  const diff = Date.now() - new Date(v).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${d}d`;
  const mo = Math.floor(d / 30);
  if (mo < 12) return `${mo}mo`;
  return `${Math.floor(mo / 12)}y`;
}

// Absolute local timestamp, e.g. "Jun 16, 2026, 3:42 PM". Client-only grid, so
// locale formatting is safe (no SSR hydration concern).
function fmtDateTime(v?: string | null): string {
  if (!v) return "";
  return new Date(v).toLocaleString("en-US", {
    month: "2-digit", day: "2-digit", year: "2-digit", hour: "numeric", minute: "2-digit",
  });
}

/* ── cell renderers ──────────────────────────────────────────── */
function StatusCell({ value }: ICellRendererParams<AllTasksRow, TaskStatus>) {
  if (!value) return null;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-[3px] text-caption font-medium leading-none ${STATUS_BADGE_STYLES[value]}`}>
      <TaskStatusIcon status={value} size={11} />
      {taskStatusLabel(value)}
    </span>
  );
}
function PriorityCell({ value }: ICellRendererParams<AllTasksRow, TaskPriority>) {
  if (!value) return null;
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-[3px] text-caption font-medium leading-none tracking-wide ${PRIORITY_META[value].badge}`}>
      {value === "NONE" ? PRIORITY_META[value].shortLabel : PRIORITY_META[value].label}
    </span>
  );
}
function ProjectCell({ data }: ICellRendererParams<AllTasksRow>) {
  const p = data?.project;
  if (!p) return <span className="text-white/20">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-block h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: p.color }} />
      <span className="truncate">{p.name}</span>
    </span>
  );
}
export function BotCell({ data, colDef, context }: Pick<ICellRendererParams<AllTasksRow>, "data" | "colDef"> & { context: GridContext }) {
  // The Assigned column's value is the display name (for sorting and filtering), so read the slug from the row.
  const slug = colDef?.field === "project.agentBotId" ? data?.project?.agentBotId : data?.agentBotId;
  if (!slug) return <span className="text-white/20">—</span>;
  const bot = context.botBySlug.get(slug);
  // TASK-3536: once the bot list has loaded, an owner missing from it was deleted.
  if (!bot) {
    const gone = context.botBySlug.size > 0;
    return (
      <span className="font-mono text-caption text-white/40" title={gone ? `${slug} was deleted` : undefined}>
        {slug}{gone && <span className="font-sans"> (deleted)</span>}
      </span>
    );
  }
  const palette = getPalette(context.colorMap, bot.color);
  const live = colDef?.field === "agentBotId" && data?.status === "IN_PROGRESS";
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="relative shrink-0">
        <BotAvatar avatar={bot.avatar} avatarRender={bot.avatar_render} palette={palette} size="xs" />
        {live && (
          <span className="absolute -right-0.5 -top-0.5 flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-blue-400 opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-blue-400" />
          </span>
        )}
      </span>
      <span className="truncate">{bot.name}</span>
    </span>
  );
}
function StepsCell({ data }: ICellRendererParams<AllTasksRow>) {
  const total = data?.stepsTotal ?? 0;
  const done = data?.stepsDone ?? 0;
  if (!total) return <span className="text-white/20">—</span>;
  const pct = Math.round((done / total) * 100);
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="h-1.5 w-12 overflow-hidden rounded-full bg-white/10">
        <span className={`block h-full rounded-full ${pct === 100 ? "bg-emerald-400/80" : "bg-blue-400/70"}`} style={{ width: `${pct}%` }} />
      </span>
      <span className="font-mono text-caption text-white/45">{done}/{total}</span>
    </span>
  );
}
function ShortIdCell({ data, context }: ICellRendererParams<AllTasksRow> & { context: GridContext }) {
  return (
    <button
      type="button"
      aria-label={`Open ${data?.shortId ?? "task"}`}
      onClick={(e) => { e.stopPropagation(); if (data) context.openTask(data.id); }}
      className="inline-flex items-center font-mono text-caption text-sky-300/80 hover:text-sky-100 focus-visible:rounded focus-visible:outline-2 focus-visible:outline-sky-300"
    >
      {data?.shortId}
    </button>
  );
}
function LabelsCell({ data }: ICellRendererParams<AllTasksRow>) {
  // One line tall (1lh): the grid centers cells by line height, which chips don't follow.
  return <TaskLabels labels={data?.labels} max={2} oneLine className="h-[1lh]" />;
}
function BoolCell({ value }: ICellRendererParams<AllTasksRow, boolean>) {
  return <span className={value ? "text-emerald-400" : "text-white/25"}>{value ? "✓" : "—"}</span>;
}

export default function AllTasksTable({ rows, bots, colorMap, onOpenTask: openTask }: {
  rows: AllTasksRow[];
  bots: BotRecord[];
  colorMap: ReturnType<typeof useBotColors>;
  onOpenTask: (id: string) => void;
}) {
  const apiRef = useRef<GridApi<AllTasksRow> | null>(null);
  const setGrid = useAllTasksView((s) => s.setGrid);
  const refreshColumns = useAllTasksView((s) => s.refreshColumns);
  // The section bar loses the grid when the table goes.
  useEffect(() => () => { apiRef.current = null; setGrid(null); }, [setGrid]);

  const botBySlug = useMemo(() => {
    const m = new Map<string, BotRecord>();
    for (const b of bots) m.set(b.slug, b);
    return m;
  }, [bots]);

  const context = useMemo<GridContext>(() => ({ botBySlug, colorMap, openTask }), [botBySlug, colorMap, openTask]);

  const theme = useMemo(
    () =>
      themeQuartz.withParams({
        accentColor: "#3b82f6",
        backgroundColor: "#0b1220",
        foregroundColor: "rgba(255,255,255,0.88)",
        chromeBackgroundColor: "#0f172a",
        headerBackgroundColor: "#0f172a",
        headerTextColor: "rgba(255,255,255,0.55)",
        headerFontWeight: 600,
        borderColor: "rgba(255,255,255,0.07)",
        rowBorder: { color: "rgba(255,255,255,0.05)" },
        columnBorder: false,
        headerColumnBorder: false,
        oddRowBackgroundColor: "rgba(255,255,255,0.012)",
        rowHoverColor: "rgba(255,255,255,0.045)",
        selectedRowBackgroundColor: "rgba(59,130,246,0.10)",
        wrapperBorderRadius: "16px",
        fontFamily: "inherit",
        fontSize: "var(--text-label)",
        headerFontSize: "var(--text-caption)",
        cellHorizontalPadding: "12px",
        browserColorScheme: "dark",
      }),
    [],
  );

  const columnDefs = useMemo<ColDef<AllTasksRow>[]>(() => [
    { field: "shortId", headerName: "Task", cellRenderer: ShortIdCell, comparator: compareTaskIds, width: 108, pinned: "left" },
    { field: "title", headerName: "Title", minWidth: 310, flex: 2, tooltipField: "title" },
    { field: "status", headerName: "Status", cellRenderer: StatusCell, comparator: compareStatus, width: 132 },
    { field: "priority", headerName: "Priority", cellRenderer: PriorityCell, comparator: comparePriority, width: 102 },
    {
      field: "agentBotId", headerName: "Assigned", width: 160, cellRenderer: BotCell,
      valueGetter: (p: ValueGetterParams<AllTasksRow>) => {
        const slug = p.data?.agentBotId;
        return slug ? (botBySlug.get(slug)?.name ?? slug) : "";
      },
    },
    { field: "project.name", headerName: "Project", width: 170, cellRenderer: ProjectCell, valueGetter: (p) => p.data?.project?.name ?? "" },
    { colId: "labels", headerName: "Labels", width: 190, cellRenderer: LabelsCell, valueGetter: (p) => p.data?.labels.join(", ") ?? "" },
    {
      colId: "steps", headerName: "Steps", width: 130, cellRenderer: StepsCell,
      valueGetter: (p: ValueGetterParams<AllTasksRow>) => (p.data?.stepsTotal ? p.data.stepsDone / p.data.stepsTotal : -1),
    },
    { field: "planned", headerName: "Planned", width: 100, cellRenderer: BoolCell, hide: true },
    { field: "updatedAt", headerName: "Updated", width: 108, valueFormatter: (p) => relTime(p.value), tooltipValueGetter: (p) => fmtDateTime(p.value as string) },
    { field: "createdAt", headerName: "Created", width: 132, valueFormatter: (p) => fmtDateTime(p.value), tooltipValueGetter: (p) => relTime(p.value as string), hide: true },
    { colId: "dependsOnCount", valueGetter: ({ data: row }) => row?.dependsOnIds.length ?? 0, headerName: "Deps", width: 90, type: "numericColumn", hide: true },
    { field: "dependedOnByCount", headerName: "Blocks", width: 100, type: "numericColumn", hide: true },
    { field: "activitiesCount", headerName: "Activity", width: 100, type: "numericColumn", hide: true },
    { field: "uploadsCount", headerName: "Uploads", width: 100, type: "numericColumn", hide: true },
    { field: "imageCount", headerName: "Images", width: 90, type: "numericColumn", hide: true },
    { field: "modelId", headerName: "Model", width: 150, hide: true },
    { field: "position", headerName: "Pos", width: 80, type: "numericColumn", hide: true },
    { field: "outcome", headerName: "What changed", width: 300, tooltipField: "outcome", hide: true },
    { field: "description", headerName: "Description", width: 300, tooltipField: "description", hide: true },
    { field: "response", headerName: "Response", width: 300, tooltipField: "response", hide: true },
    { field: "project.agentBotId", headerName: "Project PM", width: 130, hide: true, cellRenderer: BotCell, valueGetter: (p) => p.data?.project?.agentBotId ?? "" },
    { field: "project.color", headerName: "Project Color", width: 120, hide: true, valueGetter: (p) => p.data?.project?.color ?? "" },
    { field: "project.icon", headerName: "Project Icon", width: 120, hide: true, valueGetter: (p) => p.data?.project?.icon ?? "" },
    { colId: "projectCreatedAt", headerName: "Project Created", width: 132, hide: true, valueGetter: (p) => p.data?.project?.createdAt ?? "", valueFormatter: (p) => fmtDateTime(p.value), tooltipValueGetter: (p) => relTime(p.value as string) },
    { colId: "projectUpdatedAt", headerName: "Project Updated", width: 132, hide: true, valueGetter: (p) => p.data?.project?.updatedAt ?? "", valueFormatter: (p) => fmtDateTime(p.value), tooltipValueGetter: (p) => relTime(p.value as string) },
    { field: "projectId", headerName: "Project ID", width: 220, hide: true },
    { field: "id", headerName: "Task ID", width: 220, hide: true },
  ], [botBySlug]);

  const defaultColDef = useMemo<ColDef<AllTasksRow>>(() => ({
    resizable: true,
    sortable: true,
    filter: "agTextColumnFilter",
    floatingFilter: false,
    suppressHeaderMenuButton: false,
    // Vertically center custom-rendered cell content (badges/avatars).
    cellClass: "flex items-center",
  }), []);

  const saveColState = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    writeDevicePreference(DEVICE_PREF_KEYS.taskGridColumns, JSON.stringify(api.getColumnState()));
  }, []);

  const onGridReady = useCallback((event: GridReadyEvent<AllTasksRow>) => {
    apiRef.current = event.api;
    try {
      const raw = readDevicePreference(DEVICE_PREF_KEYS.taskGridColumns);
      if (raw) event.api.applyColumnState({ state: JSON.parse(raw), applyOrder: true });
    } catch { /* ignore */ }
    setGrid(event.api);
  }, [setGrid]);

  const persistColumns = useCallback(() => {
    saveColState();
    refreshColumns();
  }, [refreshColumns, saveColState]);

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1">
        <AgGridReact<AllTasksRow>
          theme={theme}
          rowData={rows}
          columnDefs={columnDefs}
          defaultColDef={defaultColDef}
          context={context}
          rowHeight={44}
          headerHeight={38}
          rowClass="cursor-pointer"
          animateRows
          enableCellTextSelection
          tooltipShowDelay={400}
          onGridReady={onGridReady}
          onColumnMoved={persistColumns}
          onColumnResized={persistColumns}
          onColumnVisible={persistColumns}
          onColumnPinned={persistColumns}
          onSortChanged={persistColumns}
          onRowClicked={(event) => {
            // The grid listens below React, so a label's stopPropagation doesn't reach it.
            const target = event.event?.target;
            if (target instanceof Element && target.closest("[data-task-label]")) return;
            if (event.data) openTask(event.data.id);
          }}
        />
      </div>
    </div>
  );
}
