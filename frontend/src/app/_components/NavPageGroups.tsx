"use client";

import type { ReactNode } from "react";
import type { NavPageGroup } from "@/lib/navigation/pageGroups";
import type { ResolvedMainMenuItem } from "@/lib/navigation/types";
import { toneOf } from "./navPanel";

const PHONE_WIDTH = 640;
const COLUMN_WIDTH = 216;

/** A grouped list's panel width: two columns on a phone, two headings to a column on wider screens. */
export function navPageGroupsWidth(groupCount: number, viewportWidth: number): number {
  if (viewportWidth < PHONE_WIDTH) return Math.min(410, viewportWidth - 16);
  return Math.min(Math.min(3, Math.max(2, Math.ceil(groupCount / 2))) * COLUMN_WIDTH, viewportWidth - 24);
}

/**
 * A section's pages under headings (Settings, TASK-4611). Reading order runs
 * down each column. The headings are labels, not links. Breakpoints follow the
 * panel's own width: one column below 300 px, three from 500 px.
 */
export default function NavPageGroups({ groups, sectionTone, idPrefix, label, renderPage }: {
  groups: readonly NavPageGroup[];
  sectionTone: string | undefined;
  idPrefix: string;
  label: string;
  renderPage: (page: ResolvedMainMenuItem) => ReactNode;
}) {
  const halfway = Math.ceil(groups.length / 2) - 1;
  return (
    <div role="group" aria-label={label} className="@container">
      <div className="columns-2 gap-x-2 [column-rule:1px_solid_rgba(164,190,242,0.13)] @max-[300px]:columns-1 @[500px]:columns-3 @[500px]:gap-x-[18px]">
        {groups.map((group, index) => (
          <section
            key={group.id}
            aria-labelledby={`${idPrefix}-${group.id}`}
            className={`flow-root break-inside-avoid pb-2 pt-1.5 @[500px]:pb-3 ${index === halfway ? "break-after-column @max-[300px]:break-after-auto" : ""} ${index % 2 === 1 ? "@[500px]:break-after-column" : "@[500px]:break-after-auto"}`}
          >
            <h2
              id={`${idPrefix}-${group.id}`}
              className="px-[9px] pb-1 pt-0.5 text-caption font-semibold uppercase leading-[18px] tracking-[0.07em] @max-[340px]:px-[5px]"
              style={{ color: toneOf(sectionTone).active }}
            >
              {group.label}
            </h2>
            <ul className="flex flex-col gap-px">{group.pages.map(renderPage)}</ul>
          </section>
        ))}
      </div>
    </div>
  );
}
