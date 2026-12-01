"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { ChevronRight, Plus, RefreshCw } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import PageShell from "@/app/_components/PageShell";
import ContinuousDiffViewer from "@/app/diffs/ContinuousDiffViewer";
import DiffDocumentModal from "@/app/diffs/DiffDocumentModal";
import { useAppStore } from "@/app/useAppStore";
import { useToolsPageControls, type ToolsChoice } from "@/app/tools/toolsPageControls";
import { useRouter, useSearchParams } from "@/lib/routing";
import AddRepoDialog from "./AddRepoDialog";
import ScopedChangesPage from "./scope/ScopedChangesPage";
import FileList from "./FileList";
import { filesRedirectTarget, repoPickerDetail, repoPickerLabel } from "./reposPages";
import { LENSES } from "./workspace/WorkspaceLensSelector";
import { resolveRequestedRepo } from "./querySelection";
import {
  REPOS_LIST_QUERY_KEY,
  WORKSPACE_STATUS_QUERY_KEY,
  useRepos,
  useWorkspaceFingerprint,
  useWorkspaceProgress,
  useWorkspaceProvenance,
  useWorkspaceStatus,
} from "./api";
import RepoScanProgress from "./RepoScanProgress";
import { PaneResizeHandle } from "./RepoWorkspaceChrome";
import { useRepoPaneWidths } from "./useRepoPaneWidths";
import { useRepoWorkspaceLayout } from "./useRepoWorkspaceLayout";
import { WORKSPACE_HEIGHT } from "./pageScroll";
import { buildWorkspaceModel, projectWorkspace } from "./workspace/buildWorkspaceModel";
import GroupedFileRail from "./workspace/GroupedFileRail";
import { workspaceDiffEntries, workspaceDocumentScope } from "./workspace/diffDocument";
import {
  parseWorkspaceQuery,
  queryForSelection,
  resolveWorkspaceFileQuery,
  serializeWorkspaceQuery,
} from "./workspace/queryState";
import { isWorkspaceLens, lensNeedsAttribution, repoFileIdentityKey, type WorkspaceLens } from "./workspace/types";

/** Inset rounded card framing each workspace pane (rail, diff, mobile single pane). */
const WORKSPACE_PANE_FRAME = "rounded-xl border border-sky-200/[0.12] shadow-[0_6px_18px_rgba(2,6,23,0.18)]";
const WORKSPACE_PANE = `overflow-hidden ${WORKSPACE_PANE_FRAME}`;

const LENS_STORAGE_KEY = "repos-workspace-lens";

const LENS_TITLES: Record<WorkspaceLens, string> = {
  all: "All repositories",
  repo: "Repository",
  bot: "By bot",
  turn: "By turn",
  task: "By task",
  status: "By status",
};

/**
 * Repos › Changes. `scope=` links (TASK-1599) read history; everything else
 * is the live workspace. Old `?mode=files` links open the Files page
 * (TASK-2168), keeping the rest of the query and the hash.
 */
export default function ReposPage() {
  const searchParams = useSearchParams();
  const location = useLocation();
  if (searchParams.get("mode") === "files") {
    return <Navigate replace to={filesRedirectTarget(location.search, location.hash)} />;
  }
  return searchParams.has("scope")
    ? <ScopedChangesPage params={new URLSearchParams(searchParams.toString())} />
    : <WorkspaceReposPage />;
}

function WorkspaceReposPage() {
  const repos = useRepos();
  const status = useWorkspaceStatus();
  const selectedUser = useAppStore((state) => state.selectedUser);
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
    const stored = window.localStorage.getItem(LENS_STORAGE_KEY);
    return isWorkspaceLens(stored) ? { ...parsedQuery, lens: stored } : parsedQuery;
  }, [parsedQuery, searchParams]);
  const attributionLens = lensNeedsAttribution(query.lens);
  const provenanceEnabled = attributionLens || query.lens === "all";
  const provenance = useWorkspaceProvenance(
    provenanceEnabled,
    status.data?.fingerprint,
    selectedUser,
  );
  const model = useMemo(
    () => buildWorkspaceModel(status.data, provenance.data),
    [provenance.data, status.data],
  );
  const repoList = useMemo(() => repos.data?.repos ?? [], [repos.data?.repos]);
  const activeRepoId = resolveRequestedRepo(repoList, query.repo)?.id
    ?? repoList[0]?.id
    ?? null;
  const resolvedTaskId = query.task
    ? Object.values(provenance.data?.tasks ?? {}).find((task) =>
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
  const [addRepoOpen, setAddRepoOpen] = useState(false);
  const [railVisible, setRailVisible] = useState(true);
  const qc = useQueryClient();
  const { containerRef, width, layout } = useRepoWorkspaceLayout();
  const { fileWidth, resize } = useRepoPaneWidths(width);

  useEffect(() => {
    window.localStorage.setItem(LENS_STORAGE_KEY, query.lens);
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
    navigateQuery(queryForSelection(query, file), scrub ? !scrub.first : false);
    if (layout === "mobile" && !scrub) setMobileDiffOpen(true);
  }

  // Cheap poll (TASK-2032): rerun the full list/status scans only when the
  // workspace fingerprint changes.
  const cheap = useWorkspaceFingerprint();
  const cheapFingerprint = cheap.data?.fingerprint;
  const lastCheap = useRef(cheapFingerprint);
  useEffect(() => {
    if (!cheapFingerprint) return;
    const previous = lastCheap.current;
    lastCheap.current = cheapFingerprint;
    if (!previous || previous === cheapFingerprint) return;
    void qc.invalidateQueries({ queryKey: REPOS_LIST_QUERY_KEY, exact: true });
    void qc.invalidateQueries({ queryKey: WORKSPACE_STATUS_QUERY_KEY, exact: true });
    // TASK-2109: an edit to an already-dirty file moves only this fingerprint,
    // not the status one below, so loaded diffs refresh here too.
    void qc.invalidateQueries({ predicate: (candidate) => candidate.queryKey[0] === "repos" && candidate.queryKey[2] === "diff" });
  }, [cheapFingerprint, qc]);

  // Live Git refresh: when status changes, refetch the diffs currently observed
  // (loaded sections); cache entries are keyed per repo/path/staged side.
  const fingerprint = status.data?.fingerprint;
  const lastFingerprint = useRef(fingerprint);
  useEffect(() => {
    if (!fingerprint || lastFingerprint.current === fingerprint) return;
    lastFingerprint.current = fingerprint;
    void qc.invalidateQueries({ predicate: (candidate) => candidate.queryKey[0] === "repos" && candidate.queryKey[2] === "diff" });
  }, [fingerprint, qc]);

  const attributionReady = Boolean(provenance.data && provenance.data.statusFingerprint === status.data?.fingerprint);
  const attributionPending = provenanceEnabled && Boolean(status.data?.totalFiles)
    && !attributionReady && provenance.isFetching;
  const attributionUnavailable = provenanceEnabled && Boolean(status.data?.totalFiles)
    && !attributionReady && !provenance.isFetching && (Boolean(provenance.error) || !selectedUser);
  const attributionNeedsRefresh = provenanceEnabled && Boolean(status.data?.totalFiles)
    && !attributionReady && !provenance.isFetching && Boolean(selectedUser);

  // A new Git fingerprint never automatically restarts the expensive scan.
  // Refresh status and open diffs, then take a new provenance snapshot on request.
  // Diff content can change without changing the status fingerprint.
  const [refreshingSince, setRefreshingSince] = useState<number | null>(null);
  async function refreshWorkspace() {
    if (refreshingSince !== null) return;
    setRefreshingSince(Date.now());
    try {
      await Promise.all([
        repos.refetch(),
        status.refetch(),
        qc.invalidateQueries({ predicate: (candidate) => candidate.queryKey[0] === "repos" && candidate.queryKey[2] === "diff" }),
      ]);
      if (provenanceEnabled && selectedUser) await provenance.refetch();
    } finally {
      setRefreshingSince(null);
    }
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
      { label: "Add repository", Icon: Plus, onClick: () => setAddRepoOpen(true) },
      { label: "Refresh", Icon: RefreshCw, onClick: () => void refreshWorkspace(), busy: refreshingSince !== null },
    ],
  });

  const activeRepo = status.data?.repos.find((repo) => repo.repo.id === activeRepoId);
  const repoFiles = activeRepo?.files ?? [];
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
  ) : attributionLens && Boolean(status.data?.totalFiles) && !attributionReady ? (
    <div className="flex h-full min-h-0 flex-col bg-slate-900/45">
      <div role="status" className="px-4 py-8 text-body text-white/60">
        {attributionPending ? "Resolving attribution…" : attributionUnavailable ? "Attribution unavailable" : "Attribution out of date"}
      </div>
    </div>
  ) : (
    <GroupedFileRail
      groups={projection.groups}
      filesByKey={model.filesByKey}
      attributionByKey={model.attributionByKey}
      fingerprint={status.data?.fingerprint ?? "unknown"}
      userId={selectedUser}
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

  const loading = repos.isLoading || status.isLoading;
  const [mountedAt] = useState(() => Date.now());
  const waiting = loading || refreshingSince !== null || attributionPending;
  // Attribution waits have no client start time; the view falls back to the server scan ages.
  const waitingSince = loading ? mountedAt : refreshingSince ?? undefined;
  const scanProgress = useWorkspaceProgress(waiting);
  const loadError = repos.error ?? status.error;
  const provenanceWarning = attributionUnavailable
    ? "Attribution unavailable — live status remains usable"
    : attributionNeedsRefresh
      ? "Attribution out of date — refresh to resolve against current Git changes"
      : attributionPending && query.lens === "all"
        ? "Resolving attribution against current Git changes…"
        : null;

  return (
    <PageShell className="min-w-0 pt-0" noScrollButton flushTop>
      {/* The desktop workspace fills what the header, scan progress and
          warnings leave, so the rail's commit bar stays on screen. On a phone
          the list scrolls with the page, like Tasks (TASK-2500). */}
      <div ref={containerRef} className={`flex min-w-0 flex-col ${layout === "workspace" ? `${WORKSPACE_HEIGHT} min-h-0` : ""}`}>

        {!loading && waiting && (
          <RepoScanProgress compact progress={scanProgress.data} fetchedAt={scanProgress.dataUpdatedAt} since={waitingSince} />
        )}

        {(model.warnings.length > 0 || provenanceWarning) && (
          <div className="flex min-h-8 items-center gap-2 overflow-x-auto border-b border-amber-400/15 bg-amber-400/[0.05] px-2 text-caption text-amber-100/70">
            {[provenanceWarning, ...model.warnings].filter(Boolean).map((warning) => (
              <span key={warning} className="shrink-0">{warning}</span>
            ))}
            {attributionNeedsRefresh && (
              <button type="button" onClick={() => void refreshWorkspace()}
                className="shrink-0 rounded px-2 py-1 text-amber-100 underline underline-offset-2 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">
                Refresh attribution
              </button>
            )}
          </div>
        )}

        {loading ? (
          <div className="flex min-h-[22rem] flex-1 items-center justify-center">
            <RepoScanProgress progress={scanProgress.data} fetchedAt={scanProgress.dataUpdatedAt} since={mountedAt} />
          </div>
        ) : loadError ? (
          <div className="m-3 rounded-xl border border-rose-400/20 bg-rose-400/10 px-4 py-3 text-body text-rose-200">
            {loadError instanceof Error ? loadError.message : "Failed to load repository workspace"}
          </div>
        ) : (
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
                      {attributionPending && attributionLens
                        ? "Resolving attribution…"
                        : attributionUnavailable && attributionLens
                          ? "Attribution unavailable"
                          : "No live changes in this view"}
                    </div>}
                  />
                </main>
              </>
            )}
          </div>
        )}
      </div>

      <AddRepoDialog
        open={addRepoOpen}
        repos={repoList}
        onClose={() => setAddRepoOpen(false)}
        onAdded={selectRepo}
      />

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
    </PageShell>
  );
}
