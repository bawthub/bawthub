"use client";

import { useRef, useState, type ComponentProps } from "react";
import type { SkillCatalogEntry } from "@/app/tools/skills/api";
import { useSkillTree, useSkillWritePending } from "@/app/tools/skills/useSkills";
import { Button, EditorDialog } from "@/lib/ui";
import { ADMIN_ONLY_NOTE } from "@/lib/useIsAdmin";
import { PaneLoadError, PaneMessage } from "./PaneMessage";
import { SkillAssignments } from "./SkillAssignments";
import { SKILL_FILE, SkillFileTree, SkillFileView, SkillHeader } from "./SkillDetail";
import { useSkillDialogEnvironment } from "./useSkillDialogEnvironment";

type AssignmentProps = Omit<ComponentProps<typeof SkillAssignments>, "skill" | "readOnly" | "onWriteStateChange">;

/** One dialog for every width. Retain its mutation/result owner when browser
 * history moves during an immediate save; never discard a late failure. */
export function SkillDialog({ readOnly = false, selectedRef, catalog, loading, catalogQuery, onSelect, assignments, assignmentsLoading, assignmentsFailed }: {
  /** Assignments shown, not changeable: the person isn't an admin. */
  readOnly?: boolean;
  selectedRef: string | null;
  catalog: SkillCatalogEntry[];
  loading: boolean;
  catalogQuery: ComponentProps<typeof PaneLoadError>["query"];
  onSelect: (ref: string | null) => void;
  assignments: AssignmentProps | null;
  assignmentsLoading: boolean;
  /** The read that failed, if one did. */
  assignmentsFailed: ComponentProps<typeof PaneLoadError>["query"] | null;
}) {
  const [shownRef, setShownRef] = useState(selectedRef);
  const [view, setView] = useState<"files" | "assignments">("files");
  const [result, setResult] = useState({ busy: false, failed: false });
  const writing = useSkillWritePending();
  // Adjust during render rather than briefly unmounting the old owner in an
  // effect. History can change the URL, but a pending/failed write stays visible
  // until settled/explicitly dismissed. Ordinary Back/Forward follows the URL.
  if (shownRef !== selectedRef && !writing && !result.busy && !result.failed) {
    setShownRef(selectedRef);
    setView("files");
  }
  const body = useRef<HTMLDivElement>(null);
  useSkillDialogEnvironment(body, shownRef !== null);
  if (shownRef === null) return null;
  const skill = catalog.find((entry) => entry.ref === shownRef);
  const pending = writing || result.busy;
  const historyChanged = shownRef !== selectedRef;
  const close = () => {
    if (pending) return;
    setResult({ busy: false, failed: false });
    onSelect(null);
  };
  return (
    <EditorDialog label={skill ? `Skill: ${skill.name}` : `Skill: ${shownRef}`}
      onClose={close} closeDisabled={pending} bodyClassName="p-0" ownAddress
      header={<>
        <h2 className="min-w-0 flex-1 break-words text-title font-semibold text-[var(--text-primary)]">{skill?.name ?? shownRef}</h2>
        <Button type="button" variant="secondary" size="lg" className="min-h-11 min-w-11 shrink-0"
          aria-label="Close skill" disabled={pending} onClick={close}>Close</Button>
      </>}
      footer={<>
        <p role="status" className="min-w-0 flex-1 text-body text-[var(--text-secondary)]">
          {pending ? "Saving assignment… Keep this dialog open until it finishes."
            : result.failed ? "Assignment not saved. See Assignments for the error; retry there or close."
              : readOnly ? ADMIN_ONLY_NOTE : "Source is read-only. Assignment changes save immediately."}
        </p>
        {result.failed && view !== "assignments" && <Button type="button" variant="secondary" size="lg"
          onClick={() => setView("assignments")}>Show error</Button>}
        <Button type="button" variant="secondary" size="lg" className="min-h-11" disabled={pending} onClick={close}>Done</Button>
      </>}>
      <div ref={body} className="min-w-0 @container" aria-busy={pending}>
        {historyChanged && <p role="status" className="px-4 py-3 text-body text-amber-200">
          {pending ? "Navigation is waiting for this assignment save."
            : "Navigation was paused so the failed assignment stays visible. Close this dialog when finished."}
        </p>}
        {skill ? <>
          <div role="group" aria-label="Skill view" className="flex flex-wrap gap-2 border-b border-[var(--border-default)] px-4 py-2">
            <Button type="button" size="lg" variant={view === "files" ? "primary" : "ghost"}
              aria-pressed={view === "files"} onClick={() => setView("files")}>Files</Button>
            <Button type="button" size="lg" variant={view === "assignments" ? "primary" : "ghost"}
              aria-pressed={view === "assignments"} onClick={() => setView("assignments")}>Assignments</Button>
          </div>
          {/* Keep both local state owners mounted when switching views. */}
          <div hidden={view !== "files"}><SkillReader key={skill.ref} skill={skill} /></div>
          <div hidden={view !== "assignments"}>
            {assignmentsLoading ? <PaneMessage>Loading assignments…</PaneMessage>
              : assignmentsFailed ? <PaneLoadError what="Can't load assignments" query={assignmentsFailed} />
                : assignments ? <SkillAssignments key={skill.ref} skill={skill} readOnly={readOnly} {...assignments} onWriteStateChange={setResult} /> : null}
          </div>
        </> : loading ? <PaneMessage>Loading skill…</PaneMessage>
          : catalogQuery.error ? <PaneLoadError what="Can't load skill" query={catalogQuery} />
            : <PaneMessage tone="error">Skill not found: {shownRef}. Close to browse the catalog.</PaneMessage>}
      </div>
    </EditorDialog>
  );
}

function SkillReader({ skill }: { skill: SkillCatalogEntry }) {
  const tree = useSkillTree(skill.ref);
  const files = tree.data?.files;
  const [picked, setPath] = useState<string | null>(null);
  const path = picked ?? files?.find((file) => file.path === SKILL_FILE)?.path ?? files?.[0]?.path ?? null;
  return <div className="min-w-0">
    <SkillHeader skill={skill} filesCount={files?.length} />
    {tree.isLoading ? <PaneMessage>Loading files…</PaneMessage>
      : tree.error ? <PaneLoadError what="Can't list files" query={tree} />
        : !files?.length ? <PaneMessage>This skill has no files.</PaneMessage>
          : <div className="grid min-w-0 grid-cols-1 border-t border-[var(--border-default)] @[44rem]:grid-cols-[13rem_minmax(0,1fr)]">
            <div className="min-w-0 border-b border-[var(--border-default)] @[44rem]:border-b-0 @[44rem]:border-r">
              <SkillFileTree files={files} activePath={path} onSelect={setPath} />
            </div>
            <SkillFileView skillRef={skill.ref} path={path} />
          </div>}
  </div>;
}
