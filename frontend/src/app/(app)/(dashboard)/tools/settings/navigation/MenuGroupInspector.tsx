"use client";

import clsx from "clsx";
import { RotateCcw, Trash2, Ungroup } from "lucide-react";
import { Badge, Button, Input, Select, Textarea } from "@/lib/ui";
import type { MainMenuGroupConfig, ResolvedMainMenuGroup } from "@/lib/navigation/types";
import { Field, ToggleRow } from "./editorKit";
import { IconField, NavigationIcon, ToneField } from "./menuAppearance";
import type { EntryRef, PlacementOption } from "./menuTree";

/** Inspector for a main-menu group (TASK-1356): it names and styles a set of pages; it has no route. */
export default function MenuGroupInspector({ selected, resolved, locked, parentOptions, onPatch, onMoveParent, onUngroup, onDelete, roomy = false }: {
  selected: EntryRef & { item: MainMenuGroupConfig };
  resolved: ResolvedMainMenuGroup;
  /** The group holds a page that must stay reachable, so it can't be hidden or deleted. */
  locked: boolean;
  parentOptions: PlacementOption[];
  onPatch: (patch: Partial<MainMenuGroupConfig>) => void;
  onMoveParent: (parentId: string) => void;
  onUngroup: () => void;
  onDelete: () => void;
  roomy?: boolean;
}) {
  const group = selected.item;
  const count = group.children.length;

  return (
    <div className={clsx("space-y-5", roomy && "mx-auto max-w-2xl")}>
      <div className="relative overflow-hidden rounded-xl border border-white/[0.1] bg-slate-950/60 p-4">
        <div className="relative flex items-center gap-3">
          <NavigationIcon icon={resolved.icon} tone={resolved.tone} className="h-14 w-14" iconClassName="h-6 w-6" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2"><p className="truncate text-reading font-semibold text-[var(--text-primary)]">{resolved.label}</p><Badge tone="stale">Group</Badge></div>
            <p className="mt-0.5 truncate text-caption text-[var(--text-muted)]">{count === 1 ? "1 page" : `${count} pages`} · opens a list, has no page of its own</p>
          </div>
        </div>
      </div>

      <div className={clsx("grid grid-cols-1 gap-3", roomy && "sm:grid-cols-2")}>
        <Field label="Group name"><Input value={group.label} onChange={(event) => onPatch({ label: event.target.value })} /></Field>
        <Field label="Placement" hint="Moving a group moves its pages with it."><Select value={selected.parentId ?? "root"} onChange={onMoveParent} options={parentOptions} className="w-full" /></Field>
        <Field label="Description" className={roomy ? "sm:col-span-2" : undefined}><Textarea value={group.description ?? ""} onChange={(event) => onPatch({ description: event.target.value })} autoGrow minRows={2} maxRows={4} /></Field>
      </div>

      <ToneField value={resolved.tone} onChange={(tone) => onPatch({ tone })} />
      <IconField value={resolved.icon} onChange={(icon) => onPatch({ icon })} />

      <ToggleRow checked={!group.hidden} disabled={locked} label="Visible" hint={locked ? "This group holds Navigation settings, which must stay reachable." : "Hiding a group hides every page in it."} onChange={(visible) => onPatch({ hidden: !visible })} />

      <p className="text-caption text-[var(--text-muted)]">To add pages, pick this group under “Place under” when adding, or set a page’s Placement to this group.</p>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 2xl:grid-cols-1">
        <Button type="button" variant="ghost" size="lg" onClick={() => onPatch({ description: undefined, icon: undefined, tone: undefined })} className="w-full"><RotateCcw className="h-4 w-4" /> Reset appearance</Button>
        <Button type="button" variant="ghost" size="lg" onClick={onUngroup} className="w-full"><Ungroup className="h-4 w-4" /> Ungroup (keep pages)</Button>
        <Button type="button" variant="ghost" size="lg" disabled={locked} onClick={onDelete} className="w-full text-red-200/70 hover:text-red-100"><Trash2 className="h-4 w-4" /> Delete group and pages</Button>
      </div>
    </div>
  );
}
