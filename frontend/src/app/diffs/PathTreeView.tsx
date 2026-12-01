import { Fragment, type ReactNode } from "react";
import { ChevronRight, Folder, FolderOpen } from "lucide-react";
import type { PathTreeNode } from "./pathTree";

/**
 * The shared directory tree renderer: collapsible directory rows and the
 * recursion, with each surface supplying its own file row. Repos' changed-file
 * rail and the skill file viewer render through this one component.
 */
export default function PathTreeView<F extends { path: string }>({
  nodes,
  depth = 0,
  groupKey,
  collapsedPaths,
  forceExpanded = false,
  onToggle,
  fileKey,
  isActiveFile,
  renderFile,
  renderDirectoryTrailing,
  directoryRowClassName = "min-h-7",
  maxIndentDepth = Infinity,
}: {
  nodes: PathTreeNode<F>[];
  depth?: number;
  /** Namespaces expansion keys and React keys when several trees share state. */
  groupKey: string;
  collapsedPaths: Set<string>;
  forceExpanded?: boolean;
  onToggle: (key: string) => void;
  fileKey: (file: F) => string;
  /** A directory holding the active file stays open even when collapsed. */
  isActiveFile?: (file: F) => boolean;
  renderFile: (file: F, depth: number) => ReactNode;
  renderDirectoryTrailing?: (node: Extract<PathTreeNode<F>, { type: "directory" }>) => ReactNode;
  /** Surface-specific density; other tree consumers keep their current default. */
  directoryRowClassName?: string;
  /** Bound indentation in compact containers without flattening the hierarchy. */
  maxIndentDepth?: number;
}) {
  return nodes.map((node) => {
    if (node.type === "file") {
      return <Fragment key={`${groupKey}:file:${fileKey(node.file)}`}>{renderFile(node.file, depth)}</Fragment>;
    }

    const expansionKey = `${groupKey}:${node.path}`;
    const expanded = forceExpanded
      || !collapsedPaths.has(expansionKey)
      || (isActiveFile ? containsActive(node, isActiveFile) : false);
    const FolderIcon = expanded ? FolderOpen : Folder;
    return (
      <div key={`${groupKey}:directory:${node.path}`}>
        <button
          type="button"
          onClick={() => onToggle(expansionKey)}
          aria-expanded={expanded}
          title={node.path}
          className={`flex ${directoryRowClassName} w-full items-center gap-1 pr-1.5 text-left text-white/55 transition-colors hover:bg-white/[0.04] hover:text-white/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70`}
          style={{ paddingLeft: `${2 + Math.min(depth, maxIndentDepth) * 10}px` }}
        >
          <ChevronRight className={`h-3 w-3 shrink-0 transition-transform motion-reduce:transition-none ${expanded ? "rotate-90" : ""}`} />
          <FolderIcon className="h-3.5 w-3.5 shrink-0 text-sky-300/65" />
          <span className="min-w-0 flex-1 truncate font-[family-name:'SF_Mono','Fira_Code','Consolas',monospace] text-caption font-medium leading-5">{node.name}</span>
          {renderDirectoryTrailing?.(node)}
        </button>
        {expanded && (
          <PathTreeView
            nodes={node.children}
            depth={depth + 1}
            groupKey={groupKey}
            collapsedPaths={collapsedPaths}
            forceExpanded={forceExpanded}
            onToggle={onToggle}
            fileKey={fileKey}
            isActiveFile={isActiveFile}
            renderFile={renderFile}
            renderDirectoryTrailing={renderDirectoryTrailing}
            directoryRowClassName={directoryRowClassName}
            maxIndentDepth={maxIndentDepth}
          />
        )}
      </div>
    );
  });
}

function containsActive<F extends { path: string }>(node: PathTreeNode<F>, isActive: (file: F) => boolean): boolean {
  if (node.type === "file") return isActive(node.file);
  return node.children.some((child) => containsActive(child, isActive));
}
