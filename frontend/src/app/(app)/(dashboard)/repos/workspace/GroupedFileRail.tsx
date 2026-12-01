import { AlertTriangle, Bot, Check, ChevronLeft, ChevronRight, CircleHelp, FolderGit2, GitCommitHorizontal, Search, SquareCheckBig, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import WorkspaceCommitDialog from "../actions/WorkspaceCommitDialog";
import { useTaskModalStore } from "@/app/tasks/useTaskModalStore";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import { BotPickerAvatar } from "@/app/chat/BotAvatar";
import { BotChip } from "@/app/chat/BotChip";
import { useStreamingBotIds } from "@/app/chat/stream/useStreamingBotIds";
import { useBotColors } from "@/app/chat/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { asBotSlug } from "@/lib/botSlug";
import { useBots } from "@/lib/useBots";
import DecisionActionButton from "../actions/DecisionActionButton";
import { buildAggregateDecisionRequest, type DecisionAction } from "../actions/buildDecisionPrompt";
import ChangeSummaryBadge from "../ChangeSummaryBadge";
import { summarizeChanges } from "../changeSummary";
import RepoFileTreeView from "../RepoFileTreeView";
import { botFileOwnership, botGroupAction } from "./botOwnership";
import { useRailScrub } from "./useRailScrub";
import { writableGroup } from "./writableGroup";
import { involvedGroups, liveSelection } from "./selection";
import { repoFileIdentityKey, type WorkspaceFile, type WorkspaceFileAttribution, type WorkspaceGroup } from "./types";
import { PAGE_SCROLL_LIST_PROPS, STICKY_ROW_TOP } from "../pageScroll";

function GroupIcon({ kind }: { kind: WorkspaceGroup["kind"] }) {
  if (kind === "turn") return <Bot className="h-3.5 w-3.5 text-cyan-300" />;
  if (kind === "task") return <SquareCheckBig className="h-3.5 w-3.5 text-emerald-300" />;
  if (kind === "shared") return <AlertTriangle className="h-3.5 w-3.5 text-amber-300" />;
  if (kind === "unattributed") return <CircleHelp className="h-3.5 w-3.5 text-violet-300" />;
  return <FolderGit2 className="h-3.5 w-3.5 text-sky-300" />;
}

export function AggregateCommitBar({
  selectedKeys,
  groups,
  filesByKey,
  attributionByKey,
  fingerprint,
  userId,
  onClear,
}: {
  selectedKeys: Set<string>;
  groups: WorkspaceGroup[];
  filesByKey: Record<string, WorkspaceFile>;
  attributionByKey: Record<string, WorkspaceFileAttribution>;
  fingerprint: string;
  userId: string;
  onClear: () => void;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [sentBotId, setSentBotId] = useState<string | null>(null);
  const selectedFiles = useMemo(
    () => [...selectedKeys].map((key) => filesByKey[key]).filter(Boolean),
    [filesByKey, selectedKeys],
  );
  const involved = useMemo(() => involvedGroups(groups, selectedKeys), [groups, selectedKeys]);
  const targetBotId = useMemo(() => {
    for (const group of involved) {
      if (group.botIds?.[0]) return group.botIds[0];
      for (const key of group.fileKeys) {
        const bot = attributionByKey[key]?.candidates.find((candidate) => candidate.botId)?.botId;
        if (bot) return bot;
      }
    }
    return null;
  }, [attributionByKey, involved]);
  const taskId = involved.flatMap((group) => group.taskIds ?? []).find(Boolean) ?? null;

  const repos = new Set(selectedFiles.map((file) => file.repoName));
  const additions = selectedFiles.reduce((total, file) => total + (file.added ?? 0), 0);
  const deletions = selectedFiles.reduce((total, file) => total + (file.deleted ?? 0), 0);

  return (
    <div className="border-t border-sky-400/25 bg-gradient-to-r from-sky-950/80 via-slate-900/90 to-slate-950/80 px-2 py-1.5">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={onClear}
          title="Clear selection (Escape)"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-white/40 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
        >
          <X className="h-3.5 w-3.5" />
        </button>
        <div className="min-w-0 flex-1">
          <span className="text-caption font-semibold text-sky-200">
            {selectedKeys.size} file{selectedKeys.size === 1 ? "" : "s"}
          </span>
          <span className="text-caption text-white/45">
            {" "}across {involved.length} group{involved.length === 1 ? "" : "s"}
            {repos.size > 1 ? ` · ${repos.size} repos` : ""}
          </span>
          <span className="ml-1.5 text-caption tabular-nums">
            {additions > 0 && <span className="text-emerald-300/80">+{additions}</span>}
            {additions > 0 && deletions > 0 && " "}
            {deletions > 0 && <span className="text-rose-300/80">−{deletions}</span>}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setDialogOpen(true)}
          disabled={!targetBotId || !userId.trim() || dialogOpen || !!sentBotId}
          title={!userId.trim() ? "Select a user first" : !targetBotId ? "No originating bot available" : "Confirm batch commit request"}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-emerald-300/25 bg-emerald-400/10 px-2.5 text-caption font-semibold text-emerald-200 shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] transition-[background-color,border-color,color,transform] duration-150 hover:border-emerald-300/45 hover:bg-emerald-400/20 hover:text-emerald-100 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300/70 motion-reduce:transition-none"
        >
          <GitCommitHorizontal className="h-3.5 w-3.5" />
          {sentBotId ? `Sent to ${sentBotId}` : "Commit selected"}
        </button>
      </div>

      {dialogOpen && (
        <WorkspaceCommitDialog
          request={buildAggregateDecisionRequest({ groups: involved, fingerprint, files: selectedFiles, attributionByKey })}
          files={selectedFiles}
          delivery={{
            userId, targetBotId: targetBotId ?? "", taskId,
            metadata: { source: "repos-workspace", action: "commit-aggregate", fileCount: selectedFiles.length, suggested_bot_id: targetBotId },
          }}
          onSent={(recipient) => {
            setSentBotId(recipient);
            setDialogOpen(false);
          }}
          onCancel={() => setDialogOpen(false)}
        />
      )}
    </div>
  );
}

export default function GroupedFileRail({
  groups,
  filesByKey,
  attributionByKey,
  fingerprint,
  userId,
  activeKey,
  scopeGroupId = null,
  onSelect,
  onCollapse,
  hiddenCleanCount = 0,
  showingClean = false,
  onToggleClean,
  pageScroll = false,
}: {
  groups: WorkspaceGroup[];
  filesByKey: Record<string, WorkspaceFile>;
  attributionByKey: Record<string, WorkspaceFileAttribution>;
  fingerprint: string;
  userId: string;
  activeKey: string | null;
  /** Group the diff document is currently scoped to (null = every file). */
  scopeGroupId?: string | null;
  /** `scrub`: selection came from press-and-drag; `first` marks the gesture's first file. */
  onSelect: (fileKey: string, groupId: string, scrub?: { first: boolean }) => void;
  onCollapse?: () => void;
  /** Worktrees with no changes left out of this view (TASK-2328). */
  hiddenCleanCount?: number;
  showingClean?: boolean;
  onToggleClean?: () => void;
  /** Scroll with the page instead of in the rail's own list (phones, TASK-2500). */
  pageScroll?: boolean;
}) {
  const openTask = useTaskModalStore((state) => state.openTask);
  const navigateToBot = useNavigateToBot();
  const { bots } = useBots();
  const botColors = useBotColors();
  const streamingBotIds = useStreamingBotIds();
  const listRef = useRef<HTMLDivElement>(null);
  useRailScrub(listRef, useCallback((fileKey: string, groupId: string, first: boolean) => {
    onSelect(fileKey, groupId, { first });
  }, [onSelect]));
  const [query, setQuery] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [collapsedPaths, setCollapsedPaths] = useState<Set<string>>(() => new Set());
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return groups;
    return groups.map((group) => ({
      ...group,
      fileKeys: group.fileKeys.filter((key) => {
        const file = filesByKey[key];
        const evidence = attributionByKey[key];
        return [group.title, group.subtitle, file?.repoName, file?.path, ...(evidence?.candidates.map((candidate) => `${candidate.botId ?? ""} ${candidate.prompt ?? ""}`) ?? [])]
          .join(" ").toLowerCase().includes(needle);
      }),
    })).filter((group) => group.fileKeys.length > 0);
  }, [attributionByKey, filesByKey, groups, query]);
  const forceExpanded = query.trim().length > 0;

  const clearSelection = useCallback(() => setSelectedKeys(new Set()), []);

  // Escape clears selection
  useEffect(() => {
    if (selectedKeys.size === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { clearSelection(); event.preventDefault(); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [clearSelection, selectedKeys.size]);

  function toggleFileSelection(fileKey: string) {
    // Worktree files are view-only in v1 (TASK-1837): never batch-commit them.
    if (filesByKey[fileKey]?.readOnly) return;
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (next.has(fileKey)) next.delete(fileKey); else next.add(fileKey);
      return next;
    });
  }

  function toggleGroupSelection(group: WorkspaceGroup) {
    setSelectedKeys((current) => {
      const next = new Set(current);
      const selectable = group.fileKeys.filter((key) => !filesByKey[key]?.readOnly);
      const allSelected = selectable.every((key) => current.has(key));
      if (allSelected) {
        for (const key of selectable) next.delete(key);
      } else {
        for (const key of selectable) next.add(key);
      }
      return next;
    });
  }

  function toggleGroupCollapsed(groupId: string) {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(groupId)) next.delete(groupId); else next.add(groupId);
      return next;
    });
  }

  function togglePath(key: string) {
    if (forceExpanded) return;
    setCollapsedPaths((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  // Files committed or reverted elsewhere drop out of the workspace; never
  // count or send a selection key whose file no longer exists.
  const liveSelectedKeys = useMemo(() => liveSelection(selectedKeys, filesByKey), [filesByKey, selectedKeys]);
  useEffect(() => {
    if (liveSelectedKeys !== selectedKeys) queueMicrotask(() => setSelectedKeys(liveSelectedKeys));
  }, [liveSelectedKeys, selectedKeys]);
  const hasSelection = liveSelectedKeys.size > 0;

  return (
    <div className={`flex flex-col bg-slate-900/45 ${pageScroll ? "" : "h-full min-h-0 overflow-hidden"}`}>
      <div className="flex items-center gap-1 border-b border-white/[0.07] p-1.5">
        <label className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-slate-950/45 px-2 focus-within:ring-1 focus-within:ring-sky-400/35">
          <Search className="h-4 w-4 shrink-0 text-white/30" />
          <span className="sr-only">Filter workspace changes</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter files, bots, prompts, tasks"
            className="min-w-0 flex-1 bg-transparent text-reading text-white/85 outline-none placeholder:text-white/25 sm:text-caption"
          />
        </label>
        {onCollapse && (
          <button type="button" onClick={onCollapse} aria-label="Collapse workspace rail" title="Collapse workspace rail" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-white/40 hover:bg-white/[0.06] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70">
            <ChevronLeft className="h-4 w-4" />
          </button>
        )}
      </div>
      <div ref={listRef} {...(pageScroll ? PAGE_SCROLL_LIST_PROPS : {})}
        className={`px-1.5 pb-2 data-[scrubbing]:cursor-ns-resize data-[scrubbing]:select-none ${pageScroll ? "" : "min-h-0 flex-1 overflow-y-auto"}`}>
        {filtered.length === 0 && (
          <div className="px-3 py-8 text-center text-caption text-white/35">
            {hiddenCleanCount > 0 && !query.trim() ? "No changes: every worktree is clean" : "No changes match this view"}
          </div>
        )}
        {filtered.map((group) => {
          const collapsed = collapsedGroups.has(group.id) && !forceExpanded;
          const files = group.fileKeys.map((key) => filesByKey[key]).filter(Boolean);
          const summary = summarizeChanges(files);
          // Actions cover only the writable files; worktree files are read-only (TASK-1837).
          const writable = writableGroup(group, filesByKey);
          const evidence = (writable?.group.fileKeys ?? []).map((key) => attributionByKey[key]);
          const hasSafeFiles = evidence.some((item) => item?.ownership === "owned");
          const hasUnsafeFiles = evidence.some((item) => !item || item.ownership !== "owned");
          // Bot groups judge safety from that bot's point of view: a file several
          // of its own turns explain is still entirely its change to commit.
          const groupBotId = group.kind === "bot" ? group.botIds?.[0] ?? null : null;
          const groupBot = groupBotId ? bots.find((bot) => bot.slug === groupBotId) : undefined;
          const groupPalette = groupBotId ? getPalette(botColors, groupBot?.color) : null;
          const groupBotBusy = groupBotId ? streamingBotIds.has(groupBotId) : false;
          const action: DecisionAction | null = !writable ? null : groupBotId
            ? botGroupAction(writable.group.fileKeys, attributionByKey, groupBotId)
            : group.kind === "turn"
            ? hasUnsafeFiles ? hasSafeFiles ? "commit-safe" : "review" : "commit-turn"
            : group.kind === "task"
              ? hasUnsafeFiles ? hasSafeFiles ? "commit-safe" : "review" : "commit-task"
              : group.kind === "shared" ? "review"
                : group.kind === "unattributed" ? "find-owner"
                  : group.kind === "no-task" ? hasSafeFiles ? "commit-safe" : "review"
                    : null;
          const targetBotId = group.botIds?.[0]
            ?? group.fileKeys.flatMap((key) => attributionByKey[key]?.candidates.map((candidate) => candidate.botId).filter(Boolean) ?? [])[0]
            ?? null;
          const selectableKeys = writable?.group.fileKeys ?? [];
          const groupAllSelected = selectableKeys.length > 0 && selectableKeys.every((key) => selectedKeys.has(key));
          const groupSomeSelected = !groupAllSelected && selectableKeys.some((key) => selectedKeys.has(key));
          // The group the diff document is showing reads as lit; the rest recede.
          const inScope = scopeGroupId === group.id;
          // Clickable group titles: task → task popup; turn → that conversation in chat.
          const openableTaskId = group.kind === "task" && group.taskIds?.length === 1 ? group.taskIds[0] : null;
          const chatBot = group.kind === "turn" || group.kind === "bot" ? asBotSlug(group.botIds?.[0], bots) : null;
          const titleAction = openableTaskId
            ? { run: () => openTask(openableTaskId), hint: "Open task" }
            : chatBot
              ? {
                run: () => navigateToBot(chatBot, { surface: "chat", thread: group.sessionId }),
                hint: group.sessionId ? "Open this conversation in chat" : `Open chat with ${groupBot?.name ?? "this bot"}`,
              }
              : null;
          const headerLabel = (
            <>
              <span className="min-w-0 flex-1">
                {groupPalette ? (
                  // Bot-display suite label: name in the bot's own accent, one look site-wide.
                  <BotChip
                    name={groupBot?.name ?? group.title}
                    palette={groupPalette}
                    showAvatar={false}
                    variant="plain"
                    size="xs"
                    className="max-w-full overflow-hidden"
                  />
                ) : (
                  <span className={`block truncate text-caption font-bold uppercase tracking-wide ${inScope ? "text-sky-50" : "text-white/95"}`}>{group.title}</span>
                )}
                {group.subtitle && <span className="block truncate text-caption font-medium normal-case tracking-normal text-white/50">{group.subtitle}</span>}
              </span>
              <ChangeSummaryBadge summary={summary} emphasized={inScope} />
            </>
          );
          const otherScoped = scopeGroupId != null && !inScope;
          return (
            // Wireframe box + shared header (sticky and opaque so scrolled rows never show through it).
            <section
              key={group.id}
              data-rail-group={group.id}
              data-in-scope={inScope || undefined}
              className={`mt-2 overflow-clip rounded-lg border border-sky-200/[0.14] transition-[background-color,opacity] duration-200 motion-reduce:transition-none ${
                otherScoped ? "opacity-70 hover:opacity-100" : ""
              } ${groupAllSelected ? "bg-sky-400/[0.06]" : inScope ? "bg-sky-400/[0.055]" : "bg-slate-950/40"}`}
            >
              {/* Sticky glass header row. Task groups split it: the chevron collapses,
                  the title opens the task popup / turn conversation (hover lifts the header). */}
              <div className={`floating-glass-surface !bg-slate-950 sticky ${STICKY_ROW_TOP} z-10 flex min-h-9 items-stretch before:pointer-events-none before:absolute before:inset-0 before:bg-sky-200/[0.08] before:opacity-0 before:transition-opacity before:duration-150 before:content-[''] has-[[data-title-action]:hover]:before:opacity-100 motion-reduce:before:transition-none ${collapsed ? "" : "border-b"}`}>
                <button
                  type="button"
                  onClick={(event) => {
                    if (event.shiftKey) {
                      event.preventDefault();
                      toggleGroupSelection(group);
                    } else {
                      toggleGroupCollapsed(group.id);
                    }
                  }}
                  aria-expanded={!collapsed}
                  aria-label={titleAction ? `${collapsed ? "Expand" : "Collapse"} ${group.title}` : undefined}
                  title="Click to expand/collapse · Shift+click to select all files for batch commit"
                  className={`relative flex items-center gap-1.5 py-1 pl-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70 ${titleAction ? "shrink-0 pr-0.5" : "min-w-0 flex-1 pr-2"}`}
                >
                  {hasSelection ? (
                    <span className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border transition-colors ${groupAllSelected ? "border-sky-400/70 bg-sky-400/25 text-sky-200" : groupSomeSelected ? "border-sky-400/40 bg-sky-400/10" : "border-white/20 bg-white/[0.03]"}`}>
                      {groupAllSelected && <Check className="h-2.5 w-2.5" />}
                      {groupSomeSelected && <span className="block h-1.5 w-1.5 rounded-sm bg-sky-400/70" />}
                    </span>
                  ) : (
                    <ChevronRight className={`h-3 w-3 shrink-0 text-white/35 transition-transform ${collapsed ? "" : "rotate-90"}`} />
                  )}
                  {groupPalette ? (
                    // Featured identity avatar (aura + live pip): a busy bot may still be changing these files.
                    <span title={groupBotBusy ? `${groupBot?.name ?? group.title} is working now` : undefined} className="flex shrink-0">
                      <BotPickerAvatar
                        avatar={groupBot?.avatar}
                        avatarRender={groupBot?.avatar_render}
                        palette={groupPalette}
                        size="sm"
                        busy={groupBotBusy}
                      />
                    </span>
                  ) : (
                    <GroupIcon kind={group.kind} />
                  )}
                  {!titleAction && headerLabel}
                </button>
                {titleAction && (
                  <button
                    type="button"
                    data-title-action
                    onClick={(event) => {
                      if (event.shiftKey) {
                        event.preventDefault();
                        toggleGroupSelection(group);
                      } else {
                        titleAction.run();
                      }
                    }}
                    title={`${titleAction.hint} · Shift+click to select all files for batch commit`}
                    className="relative flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1 pl-1 pr-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70"
                  >
                    {headerLabel}
                  </button>
                )}
                {action && writable && !hasSelection && (
                  <div className="relative ml-2 flex shrink-0 items-center pr-1">
                    <DecisionActionButton
                      compact
                      action={action}
                      group={writable.group}
                      fingerprint={fingerprint}
                      files={writable.files}
                      attributionByKey={attributionByKey}
                      targetBotId={targetBotId}
                      userId={userId}
                      taskId={group.taskIds?.[0]}
                    />
                  </div>
                )}
              </div>
              {!collapsed && (
                <>
                  <RepoFileTreeView
                    files={files}
                    groupKey={group.id}
                    activeKey={activeKey}
                    selectedKeys={hasSelection ? selectedKeys : undefined}
                    collapsedPaths={collapsedPaths}
                    forceExpanded={forceExpanded}
                    includeRepoRoot={group.repoIds.length > 1 || group.kind !== "repository"}
                    getIdentityKey={repoFileIdentityKey}
                    getRepoName={(file) => file.repoName}
                    getSecondary={(file) => groupBotId
                      ? `${botFileOwnership(attributionByKey[repoFileIdentityKey(file)], groupBotId)} (${groupBotId})`
                      : attributionByKey[repoFileIdentityKey(file)]?.ownership ?? "status only"}
                    onToggle={togglePath}
                    onSelect={(file) => onSelect(repoFileIdentityKey(file), group.id)}
                    onShiftSelect={(file) => toggleFileSelection(repoFileIdentityKey(file))}
                  />
                </>
              )}
            </section>
          );
        })}
        {onToggleClean && (hiddenCleanCount > 0 || showingClean) && (
          <button
            type="button"
            onClick={onToggleClean}
            className="mt-1 w-full rounded-md px-3 py-2 text-center text-caption text-white/45 hover:bg-white/[0.04] hover:text-white/75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
          >
            {showingClean ? "Hide worktrees with no changes" : `${hiddenCleanCount} worktree${hiddenCleanCount === 1 ? "" : "s"} with no changes hidden · Show`}
          </button>
        )}
      </div>
      {hasSelection && (
        // A page-scrolled rail keeps its commit bar on screen at the bottom.
        <div className={pageScroll ? "sticky bottom-0 z-20" : undefined}>
          <AggregateCommitBar
            selectedKeys={liveSelectedKeys}
            // The selection, not the text filter, decides what is committed.
            groups={groups}
            filesByKey={filesByKey}
            attributionByKey={attributionByKey}
            fingerprint={fingerprint}
            userId={userId}
            onClear={clearSelection}
          />
        </div>
      )}
    </div>
  );
}
