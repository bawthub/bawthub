import { useMemo } from "react";
import { Check } from "lucide-react";
import FileTypeIcon from "@/app/_components/FileTypeIcon";
import PathTreeView from "@/app/diffs/PathTreeView";
import { buildPathTree, compactPathTree, type PathTreeNode } from "@/app/diffs/pathTree";
import type { RepoFileEntry } from "./api";
import ChangeSummaryBadge from "./ChangeSummaryBadge";
import { summarizeTreeNode } from "./changeSummary";
import { shortHash } from "@/app/tasks/taskCommits/entries";
import { projectTreeFiles, type TreeProjection } from "./workspace/treeProjection";

const STATUS_STYLE: Record<string, { label: string; className: string }> = {
  M: { label: "M", className: "text-amber-300 bg-amber-400/10" },
  A: { label: "A", className: "text-emerald-300 bg-emerald-400/10" },
  D: { label: "D", className: "text-rose-300 bg-rose-400/10" },
  R: { label: "R", className: "text-sky-300 bg-sky-400/10" },
  T: { label: "T", className: "text-violet-300 bg-violet-400/10" },
  U: { label: "U", className: "text-rose-300 bg-rose-400/10" },
  "?": { label: "?", className: "text-white/50 bg-white/5" },
};

type TreeNode<T extends RepoFileEntry> = PathTreeNode<TreeProjection<T>>;

function FileRow<T extends RepoFileEntry>({
  file,
  depth,
  activeKey,
  selectedKeys,
  twoParts,
  commit,
  onSelect,
  onShiftSelect,
}: {
  file: TreeProjection<T>;
  depth: number;
  activeKey: string | null;
  selectedKeys?: Set<string>;
  /** Listed twice: once for its staged part, once for its unstaged one. */
  twoParts: boolean;
  /** The commit this row's change came from, when its path has a row per commit. */
  commit?: string;
  onSelect: (file: T) => void;
  onShiftSelect?: (file: T) => void;
}) {
  const style = STATUS_STYLE[file.status] ?? STATUS_STYLE["?"];
  // An untracked directory arrives as "dir/"; show "dir/" rather than a blank row (TASK-2328).
  const segments = file.sourcePath.split("/").filter(Boolean);
  const basename = segments.length ? `${segments.at(-1)}${file.sourcePath.endsWith("/") ? "/" : ""}` : file.sourcePath;
  const isSelected = selectedKeys?.has(file.identityKey) ?? false;
  const hasSelection = selectedKeys && selectedKeys.size > 0;
  return (
    <button
      type="button"
      data-rail-file-key={file.identityKey}
      onClick={(event) => {
        if (event.shiftKey && onShiftSelect) {
          event.preventDefault();
          onShiftSelect(file.originalFile);
        } else {
          onSelect(file.originalFile);
        }
      }}
      title={`${file.treePath}${file.secondary ? ` · ${file.secondary}` : ""}${onShiftSelect ? " · Shift+click to select for batch commit" : ""}`}
      className={`flex min-h-8 w-full items-center gap-1.5 pr-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70 ${isSelected ? "bg-sky-400/15 ring-1 ring-inset ring-sky-400/25" : activeKey === file.identityKey ? "bg-sky-400/10" : "hover:bg-white/[0.04]"}`}
      style={{ paddingLeft: `${5 + depth * 10}px` }}
    >
      {hasSelection && (
        <span className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border transition-colors ${isSelected ? "border-sky-400/70 bg-sky-400/25 text-sky-200" : "border-white/20 bg-white/[0.03]"}`}>
          {isSelected && <Check className="h-2.5 w-2.5" />}
        </span>
      )}
      <FileTypeIcon path={file.sourcePath} className="h-[18px] w-[18px]" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-[family-name:'SF_Mono','Fira_Code','Consolas',monospace] text-caption font-medium leading-5 text-white/88">{basename}</span>
        {/* Under the name: beside it, a deep folder in the desktop rail leaves no room for the name. */}
        {commit && <code className="block pb-1 text-caption leading-4 text-white/60">{shortHash(commit)}</code>}
      </span>
      {file.submodule && <span className="shrink-0 rounded bg-white/10 px-1 text-caption text-white/50">sub</span>}
      {/* A file with staged and unstaged edits has two rows; name both parts so they don't read as duplicates. */}
      {file.originalFile.staged && <span className="shrink-0 rounded bg-emerald-400/10 px-1 text-caption text-emerald-200/70" title="Staged changes">staged</span>}
      {twoParts && !file.originalFile.staged && <span className="shrink-0 rounded bg-amber-400/10 px-1 text-caption text-amber-200/70" title="Changes that are not staged">unstaged</span>}
      <span className={`w-4 shrink-0 rounded-sm text-center text-caption font-semibold ${style.className}`} title={style.label}>{style.label}</span>
      {(file.added != null || file.deleted != null) && (
        <span className="w-[4rem] shrink-0 text-right text-caption font-[family-name:'SF_Mono','Consolas',monospace] tabular-nums">
          {file.added != null && <span className="text-emerald-300/80">+{file.added}</span>}
          {file.added != null && file.deleted != null && " "}
          {file.deleted != null && <span className="text-rose-300/80">−{file.deleted}</span>}
        </span>
      )}
    </button>
  );
}

export default function RepoFileTreeView<T extends RepoFileEntry>({
  files,
  groupKey,
  activeKey,
  selectedKeys,
  collapsedPaths,
  forceExpanded,
  includeRepoRoot = false,
  getIdentityKey,
  getRepoName,
  getSecondary,
  getCommit,
  onToggle,
  onSelect,
  onShiftSelect,
}: {
  files: T[];
  groupKey: string;
  activeKey: string | null;
  selectedKeys?: Set<string>;
  collapsedPaths: Set<string>;
  forceExpanded: boolean;
  includeRepoRoot?: boolean;
  getIdentityKey: (file: T) => string;
  getRepoName?: (file: T) => string;
  getSecondary?: (file: T) => string | undefined;
  getCommit?: (file: T) => string | undefined;
  onToggle: (key: string) => void;
  onSelect: (file: T) => void;
  onShiftSelect?: (file: T) => void;
}) {
  const decorated = useMemo(() => projectTreeFiles(files, {
    includeRepoRoot,
    getIdentityKey,
    getRepoName,
    getSecondary,
  }), [files, getIdentityKey, getRepoName, getSecondary, includeRepoRoot]);
  const tree = useMemo(
    () => compactPathTree(buildPathTree(decorated)),
    [decorated],
  ) as TreeNode<T>[];
  const stagedPaths = useMemo(() => new Set(decorated.flatMap((file) => file.originalFile.staged ? [file.treePath] : [])), [decorated]);
  return (
    <PathTreeView
      nodes={tree}
      groupKey={groupKey}
      collapsedPaths={collapsedPaths}
      forceExpanded={forceExpanded}
      onToggle={onToggle}
      fileKey={(file) => file.identityKey}
      isActiveFile={activeKey ? (file) => file.identityKey === activeKey : undefined}
      renderFile={(file, depth) => (
        <FileRow
          file={file}
          depth={depth}
          activeKey={activeKey}
          selectedKeys={selectedKeys}
          twoParts={stagedPaths.has(file.treePath)}
          commit={getCommit?.(file.originalFile)}
          onSelect={onSelect}
          onShiftSelect={onShiftSelect}
        />
      )}
      renderDirectoryTrailing={(node) => (
        <ChangeSummaryBadge summary={summarizeTreeNode(node)} className="px-1 opacity-80" />
      )}
    />
  );
}
