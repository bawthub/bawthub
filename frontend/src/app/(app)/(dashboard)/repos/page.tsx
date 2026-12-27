"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { Files, Plus, RefreshCw } from "lucide-react";
import Link from "@/lib/AppLink";
import PageShell from "@/app/_components/PageShell";
import { useToolsPageControls, type ToolsAction } from "@/app/tools/toolsPageControls";
import { useAppStore } from "@/lib/useAppStore";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { useRouter, useSearchParams } from "@/lib/routing";
import { useBots } from "@/lib/useBots";
import { useIsAdmin } from "@/lib/useIsAdmin";
import AddRepoDialog from "./AddRepoDialog";
import { refreshRepoWork, useRepoWork, useWorkspaceProgress } from "./api";
import { resolveRequestedRepo } from "./querySelection";
import { filesRedirectTarget } from "./reposPages";
import RepoScanProgress from "./RepoScanProgress";
import ScopedChangesPage from "./scope/ScopedChangesPage";
import { BOARD_STATUSES, boardBots, boardHref, findRow, NO_FILTERS, rowStatus, UNKNOWN_BOT, type BoardFilters } from "./work/filters";
import RepoWorkBoard from "./work/RepoWorkBoard";
import { trackedRepos, workspaceData, type RepoWork } from "./work/repoWorkState";
import WorkDetail from "./work/WorkDetail";
import { buildWorkspaceModel } from "./workspace/buildWorkspaceModel";
import WorkspacePage from "./workspace/WorkspacePage";

/**
 * Repos › Changes (TASK-3722): what is being worked on. `work=` opens one piece
 * of work, `view=`/`file=` links the full file workspace, and `scope=` links
 * (TASK-1599) read history. Old `?mode=files` links open the Files page.
 */
export default function ReposPage() {
  const searchParams = useSearchParams();
  const location = useLocation();
  if (searchParams.get("mode") === "files") {
    return <Navigate replace to={filesRedirectTarget(location.search, location.hash)} />;
  }
  return searchParams.has("scope")
    ? <ScopedChangesPage params={new URLSearchParams(searchParams.toString())} />
    : <LiveReposPage />;
}

function LiveReposPage() {
  const userId = useAppStore((state) => state.selectedUser);
  const { work, stream } = useRepoWork(userId);
  const progress = useWorkspaceProgress();
  const searchParams = useSearchParams();
  const router = useRouter();
  const [filters, setFilters] = useState<BoardFilters>(NO_FILTERS);
  const [addOpen, setAddOpen] = useState(false);
  // Only an admin may add one, so nobody else is offered it.
  const onAdd = useIsAdmin() ? () => setAddOpen(true) : undefined;
  const [refresh, setRefresh] = useState<{ state: "idle" | "busy" } | { state: "failed"; shown: string | undefined }>({ state: "idle" });
  const [mountedAt] = useState(() => Date.now());
  const rootRef = useRef<HTMLDivElement>(null);
  const boardScroll = useRef(0);

  const repos = useMemo(() => trackedRepos(work), [work]);
  const requestedRepo = searchParams.get("repo");
  const mainRepos = repos.filter((repo) => repo.kind === "repo");
  const repoId = resolveRequestedRepo(mainRepos, requestedRepo)?.id ?? null;
  const workId = searchParams.get("work");
  const workspace = !workId && (searchParams.has("view") || searchParams.has("file"));
  const board = !workId && !workspace;
  const loaded = Boolean(work && (work.ready || work.rows.length));

  // Coming back from a row lands where the reader left the list.
  useLayoutEffect(() => {
    const scroller = rootRef.current?.closest(".app-scroll-container");
    if (scroller && loaded) scroller.scrollTop = board ? boardScroll.current : 0;
  }, [board, loaded, workId]);
  const rememberScroll = () => {
    boardScroll.current = rootRef.current?.closest(".app-scroll-container")?.scrollTop ?? 0;
  };

  const refreshing = refresh.state === "busy";
  // A later finished read makes an earlier failed refresh old news.
  const refreshFailed = refresh.state === "failed" && Boolean(work && (work.updating || work.generatedAt === refresh.shown));

  async function refreshAll() {
    if (refreshing) return;
    setRefresh({ state: "busy" });
    const shown = work?.generatedAt;
    setRefresh(await refreshRepoWork().then(() => ({ state: "idle" as const }), () => ({ state: "failed" as const, shown })));
  }

  const selectRepo = (next: string | null) => {
    boardScroll.current = 0;
    router.push(boardHref(next));
  };
  const actions: ToolsAction[] = [
    ...(onAdd ? [{ label: "Add repository", Icon: Plus, onClick: onAdd }] : []),
    { label: "Refresh", Icon: RefreshCw, onClick: () => void refreshAll(), busy: refreshing },
  ];

  return (
    <PageShell className="min-w-0 pt-0" noScrollButton flushTop>
      <div ref={rootRef}>
        {!loaded || !work ? (
          <div className="flex min-h-[22rem] flex-col items-center justify-center">
            {stream === "lost" && <p role="alert" className="text-body text-[#ffda94]">The server isn’t answering. Trying again…</p>}
            <RepoScanProgress progress={progress.data} fetchedAt={progress.dataUpdatedAt} since={mountedAt} />
          </div>
        ) : board ? (
          <>
            <BoardControls work={work} filters={filters} onFilters={setFilters} actions={actions} />
            {requestedRepo && !repoId
              ? <Gone text={work.updating ? "Reading this repository…" : "This repository isn’t on the list any more."} href="/repos" />
              : <RepoWorkBoardWithNames work={work} stream={stream} repoId={repoId} filters={filters} onFilters={setFilters}
                onRepo={selectRepo} onOpen={rememberScroll} onAdd={onAdd}
                onRefresh={() => void refreshAll()} refreshing={refreshing} refreshFailed={refreshFailed} />}
          </>
        ) : (
          <WorkOpen work={work} live={stream === "live" && work.ready} workId={workId} userId={userId}
            backHref={boardHref(repoId)} actions={actions} onAdd={onAdd}
            onRefresh={() => void refreshAll()} refreshing={refreshing} />
        )}
      </div>
      <AddRepoDialog open={addOpen} repos={mainRepos} onClose={() => setAddOpen(false)} onAdded={selectRepo} />
    </PageShell>
  );
}

function RepoWorkBoardWithNames(props: Omit<Parameters<typeof RepoWorkBoard>[0], "botName" | "botIcon">) {
  const { bots } = useBots();
  const botIcon = useBotIcon();
  return <RepoWorkBoard {...props} botName={(id) => bots.find((bot) => bot.slug === id)?.name ?? id} botIcon={botIcon} />;
}

function BoardControls({ work, filters, onFilters, actions }: {
  work: RepoWork; filters: BoardFilters; onFilters: (next: BoardFilters) => void; actions: ToolsAction[];
}) {
  const { bots } = useBots();
  const botIcon = useBotIcon();
  const present = new Set(work.rows.map(rowStatus));
  if (filters.status) present.add(filters.status);
  useToolsPageControls("/repos", {
    search: { label: "Search tasks, bots, files or commits", value: filters.query, onChange: (query) => onFilters({ ...filters, query }) },
    choices: [
      {
        label: "Bot", value: filters.bot, onChange: (bot) => onFilters({ ...filters, bot }),
        options: [
          { value: "", label: "Any bot" },
          ...boardBots(work).map((id) => ({ value: id, label: bots.find((bot) => bot.slug === id)?.name ?? id, icon: botIcon(id) })),
          { value: UNKNOWN_BOT, label: "Unknown" },
        ],
      },
      {
        label: "Status", value: filters.status, onChange: (status) => onFilters({ ...filters, status }),
        options: [{ value: "", label: "Any status" }, ...BOARD_STATUSES.filter((status) => present.has(status)).map((status) => ({ value: status, label: status }))],
      },
    ],
    actions: [{ label: "All files", Icon: Files, href: "/repos?view=all" }, ...actions],
  });
  return null;
}

/** One piece of work, or the full file workspace: both read the same matched files. */
function WorkOpen({ work, live, workId, userId, backHref, actions, onAdd, onRefresh, refreshing }: {
  work: RepoWork; live: boolean; workId: string | null; userId: string; backHref: string;
  actions: ToolsAction[]; onAdd?: () => void; onRefresh: () => void; refreshing: boolean;
}) {
  const data = useMemo(() => workspaceData(work, live), [live, work]);
  const model = useMemo(() => buildWorkspaceModel(data.status, data.provenance), [data]);
  if (!workId) {
    return <WorkspacePage work={work} model={model} fingerprint={data.status.fingerprint} userId={userId} live={live}
      backHref={backHref} onAdd={onAdd} onRefresh={onRefresh} refreshing={refreshing} />;
  }
  const row = findRow(work.rows, workId);
  return (
    <>
      <DetailControls actions={actions} />
      {row
        ? <WorkDetail key={workId} row={row} repoName={work.repos.find((repo) => repo.id === row.repoId)?.name ?? ""} model={model}
          fingerprint={data.status.fingerprint} userId={userId} current={live} backHref={backHref} />
        : <Gone text="This work has moved on: its changes were committed, merged or undone." href={backHref} />}
    </>
  );
}

function DetailControls({ actions }: { actions: ToolsAction[] }) {
  useToolsPageControls("/repos", { actions });
  return null;
}

function Gone({ text, href }: { text: string; href: string }) {
  const ref = useRef<HTMLAnchorElement>(null);
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  return (
    <div role="status" className="mx-auto max-w-xl px-4 py-16 text-center text-body text-white/75">
      <p>{text}</p>
      <Link ref={ref} href={href} className="mt-3 inline-flex min-h-11 items-center rounded-lg px-3 text-[#89daff] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">Back to changes</Link>
    </div>
  );
}
