"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ChevronRight, Plus, RefreshCw } from "lucide-react";
import Link from "@/lib/AppLink";
import ContinuousDiffViewer from "@/app/diffs/ContinuousDiffViewer";
import DiffDocumentModal from "@/app/diffs/DiffDocumentModal";
import { useToolsPageControls, type ToolsChoice } from "@/app/tools/toolsPageControls";
import { useRouter, useSearchParams } from "@/lib/routing";
import FileList from "../FileList";
import { repoPickerDetail, repoPickerLabel } from "../reposPages";
import { LENSES } from "./WorkspaceLensSelector";
import { resolveRequestedRepo } from "../querySelection";
import { trackedRepos, type RepoWork } from "../work/repoWorkState";
import { PaneResizeHandle } from "../RepoWorkspaceChrome";
import { useRepoPaneWidths } from "../useRepoPaneWidths";
import { useRepoWorkspaceLayout } from "../useRepoWorkspaceLayout";
import { WORKSPACE_HEIGHT } from "../pageScroll";
import { projectWorkspace } from "./buildWorkspaceModel";
import GroupedFileRail from "./GroupedFileRail";
import { workspaceDiffEntries, workspaceDocumentScope } from "./diffDocument";
import {
  parseWorkspaceQuery,
  queryForSelection,
  resolveWorkspaceFileQuery,
  serializeWorkspaceQuery,
} from "./queryState";
import { isWorkspaceLens, repoFileIdentityKey, type WorkspaceLens, type WorkspaceModel } from "@/lib/repoWorkspace";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";

/** Inset rounded card framing each workspace pane (rail, diff, mobile single pane). */
const WORKSPACE_PANE_FRAME = "rounded-xl border border-sky-200/[0.12] shadow-[0_6px_18px_rgba(2,6,23,0.18)]";
const WORKSPACE_PANE = `overflow-hidden ${WORKSPACE_PANE_FRAME}`;


const LENS_TITLES: Record<WorkspaceLens, string> = {
  all: "All repositories",
  repo: "Repository",
  bot: "By bot",
  turn: "By turn",
  task: "By task",
  status: "By status",
};

/**
 * Every changed file in one place, grouped by repository, bot, turn, task or
 * status. Links to a file or a grouping open this; the board links to it as
 * "All files".
 */
export default function WorkspacePage({ work, model, fingerprint, userId, live, backHref, onAdd, onRefresh, refreshing }: {
  work: RepoWork;
  model: WorkspaceModel;
  fingerprint: string;
  userId: string;
  live: boolean;
  backHref: string;
  onAdd?: () => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const parsedQuery = useMemo(
    () => parseWorkspaceQuery(new URLSearchParams(searchParams.toString())),
    [searchParams],
  );
  const query = useMemo(() => {
    if (searchParams.has("view") || searchParams.has("repo") || searchParams.has("file")) {
      return parsedQuery;
    }
    const stored = readDevicePreference(DEVICE_PREF_KEYS.repoLens);
    return isWorkspaceLens(stored) ? { ...parsedQuery, lens: stored } : parsedQuery;
  }, [parsedQuery, searchParams]);
  const repoList = useMemo(() => trackedRepos(work), [work]);
  const activeRepoId = resolveRequestedRepo(repoList, query.repo)?.id
    ?? repoList[0]?.id
    ?? null;
  const resolvedTaskId = query.task
    ? Object.values(work.tasks).find((task) =>
        task.id === query.task || task.shortId.toLowerCase() === query.task?.toLowerCase()
      )?.id ?? query.task
    : null;
  const [showClean, setShowClean] = useState(false);
  const projection = useMemo(
    () => projectWorkspace(model, query.lens, {
      repoId: activeRepoId,
      botId: query.bot,
      turnId: query.turn,
      taskId: resolvedTaskId,
      showClean,
    }),
    [activeRepoId, model, query.bot, query.lens, query.turn, resolvedTaskId, showClean],
  );
  const requestedSelection = useMemo(
    () => resolveWorkspaceFileQuery(
      query,
      repoList,
      Object.values(model.filesByKey),
    ),
    [model.filesByKey, query, repoList],
  );
  const requestedKey = requestedSelection ? repoFileIdentityKey(requestedSelection) : null;
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // The tree groups are navigation scopes. A file click reads only its group;
  // a repo lens reads its repository. Search and action selection never filter
  // the document. The URL's file identity alone cannot infer a tree group.
  const [openedGroup, setOpenedGroup] = useState<{ lens: WorkspaceLens; id: string } | null>(null);
  const scope = useMemo(
    () => workspaceDocumentScope(projection, openedGroup?.lens === query.lens ? openedGroup.id : null),
    [projection, openedGroup, query.lens],
  );
  const selectedKey = openedGroup?.lens === query.lens && activeKey && scope.fileKeys.includes(activeKey)
    ? activeKey
    : requestedKey && scope.fileKeys.includes(requestedKey)
      ? requestedKey
      : activeKey && scope.fileKeys.includes(activeKey)
        ? activeKey
        : scope.fileKeys[0] ?? null;
  const documentEntries = useMemo(
    () => workspaceDiffEntries(scope.fileKeys, model.filesByKey, model.attributionByKey),
    [model.attributionByKey, model.filesByKey, scope.fileKeys],
  );
  const [jumpRequest, setJumpRequest] = useState<{ id: string; nonce: number } | null>(null);
  const requestJump = (id: string) => setJumpRequest((current) => ({ id, nonce: (current?.nonce ?? 0) + 1 }));
  // Back/forward or pasted deep links are explicit selections too.
  const [lastRequestedKey, setLastRequestedKey] = useState(requestedKey);
  if (requestedKey !== lastRequestedKey) {
    setLastRequestedKey(requestedKey);
    if (requestedKey && model.filesByKey[requestedKey]) {
      if (!scope.fileKeys.includes(requestedKey)) setOpenedGroup(null);
      requestJump(requestedKey);
    }
  }
  const documentScopeKey = `repos:${query.lens}:${query.lens === "repo" ? activeRepoId : ""}:${query.bot ?? ""}:${query.turn ?? ""}:${resolvedTaskId ?? ""}:${scope.groupId ?? "all"}`;
  const [readingPosition, setReadingPosition] = useState<{ scope: string; id: string } | null>(null);
  const readingKey = readingPosition?.scope === documentScopeKey ? readingPosition.id : null;
  const handleActiveChange = (id: string) => setReadingPosition({ scope: documentScopeKey, id });
  const railActiveKey = readingKey && scope.fileKeys.includes(readingKey) ? readingKey : selectedKey;
  const railActiveFile = railActiveKey ? model.filesByKey[railActiveKey] : null;
  const documentTitle = scope.label
    ? `Live changes · ${scope.label}`
    : query.lens === "repo"
      ? `Live changes · ${repoList.find((repo) => repo.id === activeRepoId)?.name ?? "Repository"}`
      : `Live changes · ${LENS_TITLES[query.lens]}`;
  const [mobileDiffOpen, setMobileDiffOpen] = useState(false);
  const [railVisible, setRailVisible] = useState(true);
  const { containerRef, width, layout } = useRepoWorkspaceLayout();
  const { fileWidth, resize } = useRepoPaneWidths(width);

  useEffect(() => {
    writeDevicePreference(DEVICE_PREF_KEYS.repoLens, query.lens);
  }, [query.lens]);

  function navigateQuery(next: ReturnType<typeof parseWorkspaceQuery>, replace = false) {
    const href = serializeWorkspaceQuery(next);
    if (replace) router.replace(href); else router.push(href);
  }

  function selectLens(lens: WorkspaceLens) {
    setOpenedGroup(null);
    navigateQuery({
      ...query,
      lens,
      bot: lens === "bot" ? query.bot : null,
      turn: lens === "turn" ? query.turn : null,
      task: lens === "task" ? query.task : null,
      repo: lens === "repo" ? activeRepoId : query.repo,
    });
  }

  function selectRepo(repoId: string) {
    setOpenedGroup(null);
    navigateQuery({ ...query, lens: "repo", repo: repoId, bot: null, turn: null, task: null, file: null, staged: null });
  }

  function selectFileKey(fileKey: string, groupId?: string, scrub?: { first: boolean }) {
    const file = model.filesByKey[fileKey];
    if (!file) return;
    // Group identity comes from the clicked tree row, not the file: a shared
    // file may appear under multiple task/turn headings with different scopes.
    setOpenedGroup(groupId ? { lens: query.lens, id: groupId } : null);
    setActiveKey(fileKey);
    requestJump(fileKey);
    // A drag-scrub is one history entry: push on its first file, replace after.
    // On a phone the file opens over the list, so choosing it is no step of its own.
    navigateQuery(queryForSelection(query, file), scrub ? !scrub.first : layout === "mobile");
    if (layout === "mobile" && !scrub) setMobileDiffOpen(true);
  }

  // Header row (TASK-2168): the lenses are Changes' views; the Repository
  // lens adds a repo picker; Add and Refresh are its actions.
  const choices: ToolsChoice[] = [{
    label: "Repository workspace view", view: true, value: query.lens,
    options: LENSES.map(({ id, label }) => ({ value: id, label })),
    onChange: (next) => { if (isWorkspaceLens(next)) selectLens(next); },
  }];
  if (query.lens === "repo" && activeRepoId) {
    choices.push({
      label: "Repository", value: activeRepoId, menuMinWidth: 360,
      options: repoList.map((repo) => ({
        value: repo.id, label: repoPickerLabel(repo), description: repoPickerDetail(repo),
      })),
      onChange: selectRepo,
    });
  }
  useToolsPageControls("/repos", {
    choices,
    actions: [
      ...(onAdd ? [{ label: "Add repository", Icon: Plus, onClick: onAdd }] : []),
      { label: "Refresh", Icon: RefreshCw, onClick: onRefresh, busy: refreshing },
    ],
  });

  const repoFiles = Object.values(model.filesByKey).filter((file) => file.repoId === activeRepoId);
  const repoActiveFile = railActiveFile?.repoId === activeRepoId ? railActiveFile : null;
  const rail = query.lens === "repo" ? (
    <FileList
      files={repoFiles}
      activeFile={repoActiveFile}
      onSelect={(file) => {
        const workspaceFile = repoFiles.find((candidate) =>
          candidate.path === file.path && candidate.staged === file.staged
        );
        if (workspaceFile) selectFileKey(repoFileIdentityKey(workspaceFile));
      }}
      onCollapse={layout === "workspace" ? () => setRailVisible(false) : undefined}
      pageScroll={layout === "mobile"}
    />
  ) : (
    <GroupedFileRail
      groups={projection.groups}
      filesByKey={model.filesByKey}
      attributionByKey={model.attributionByKey}
      fingerprint={fingerprint}
      userId={userId}
      activeKey={railActiveKey}
      scopeGroupId={scope.groupId}
      onSelect={selectFileKey}
      onCollapse={layout === "workspace" ? () => setRailVisible(false) : undefined}
      hiddenCleanCount={projection.hiddenCleanCount}
      showingClean={showClean}
      onToggleClean={() => setShowClean((value) => !value)}
      pageScroll={layout === "mobile"}
    />
  );

  const notes = [...(live ? [] : ["Showing the last saved changes. Commits can be requested once this is up to date."]), ...model.warnings];

  return (
    <>
      {/* The desktop workspace fills what the header, scan progress and
          warnings leave, so the rail's commit bar stays on screen. On a phone
          the list scrolls with the page, like Tasks (TASK-2500). */}
      <div ref={containerRef} className={`flex min-w-0 flex-col ${layout === "workspace" ? `${WORKSPACE_HEIGHT} min-h-0` : ""}`}>

        <Link href={backHref} className="inline-flex min-h-9 shrink-0 items-center gap-1.5 self-start rounded-md px-1.5 text-body text-[#89daff] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">
          <ArrowLeft className="h-4 w-4" aria-hidden />Back to changes
        </Link>

        {notes.length > 0 && (
          <div role="status" className="border-b border-amber-400/15 bg-amber-400/[0.05] px-2 py-1.5 text-caption text-amber-100/80">
            {notes.map((note) => <span key={note} className="block">{note}</span>)}
          </div>
        )}

          <div className="flex min-h-[22rem] min-w-0 flex-1 gap-0.5 p-1.5">
            {layout === "mobile" ? (
              <section
                className={`min-w-0 flex-1 overflow-clip ${WORKSPACE_PANE_FRAME}`}
                aria-label={`${query.lens} changes`}
              >
                {rail}
              </section>
            ) : (
              <>
                {railVisible && (
                  <>
                    <section
                      className={`min-h-0 shrink-0 ${WORKSPACE_PANE}`}
                      style={{ width: Math.min(query.lens === "repo" ? fileWidth : Math.max(fileWidth, 320), Math.max(260, width - 520)) }}
                      aria-label={`${query.lens} changes`}
                    >
                      {rail}
                    </section>
                    <PaneResizeHandle label="Resize workspace rail and diff panes" onPointerDown={resize} />
                  </>
                )}
                <main className={`min-h-0 min-w-0 flex-1 ${WORKSPACE_PANE}`} aria-label="File diffs">
                  <ContinuousDiffViewer
                    key={documentScopeKey}
                    entries={documentEntries}
                    title={documentTitle}
                    navigator="external"
                    hideFilesButton
                    initialId={requestedKey && model.filesByKey[requestedKey] ? requestedKey : null}
                    restoreKey={documentScopeKey}
                    onActiveChange={handleActiveChange}
                    jumpRequest={jumpRequest}
                    leadingControl={railVisible ? undefined : (
                      <button
                        type="button"
                        onClick={() => setRailVisible(true)}
                        aria-label="Show workspace rail"
                        title="Show workspace rail"
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/60 transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    )}
                    emptyState={<div className="px-4 py-12 text-center text-body text-white/50">
                      {notes.length || work.repos.some((repo) => repo.unreadable) ? "No changes found in what was checked" : "No open changes in this view"}
                    </div>}
                  />
                </main>
              </>
            )}
          </div>
      </div>

      {layout === "mobile" && mobileDiffOpen && (
        <DiffDocumentModal
          key={documentScopeKey}
          entries={documentEntries}
          title={documentTitle}
          initialId={selectedKey}
          onActiveChange={handleActiveChange}
          navigator="external"
          hideFilesButton
          leadingControl={(
            <button type="button" onClick={() => setMobileDiffOpen(false)}
              className="min-h-11 shrink-0 rounded-lg px-2 text-body text-sky-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">
              Files
            </button>
          )}
          onClose={() => setMobileDiffOpen(false)}
        />
      )}
    </>
  );
}
