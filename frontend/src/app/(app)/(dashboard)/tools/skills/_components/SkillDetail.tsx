"use client";

import clsx from "clsx";
import { useMemo, useState, type ReactNode } from "react";
import { ExternalLink, GitBranch } from "lucide-react";
import FileTypeIcon from "@/app/_components/FileTypeIcon";
import HighlightedCode from "@/app/chat/HighlightedCode";
import PathTreeView from "@/app/diffs/PathTreeView";
import { buildPathTree } from "@/app/diffs/pathTree";
import type { SkillCatalogEntry, SkillFileNode } from "@/app/tools/skills/api";
import { formatTokens } from "@/app/tools/skills/model";
import { useSkillFile, useSkillTree } from "@/app/tools/skills/useSkills";
import Link from "@/lib/AppLink";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import { serializeWorkspaceQuery } from "../../../repos/workspace/queryState";
import { PaneMessage, errorText } from "./PaneMessage";

const MONO = "font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace]";
const SKILL_FILE = "SKILL.md";

/** Display-only split of a leading YAML frontmatter block, so Rendered shows it as code. */
function splitFrontmatter(text: string): { front: string | null; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  return match ? { front: match[1], body: text.slice(match[0].length) } : { front: null, body: text };
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  return `${(size / 1024).toFixed(1)} KB`;
}

function relativeAge(iso: string | null): string | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  const minutes = Math.max(0, Math.round((Date.now() - then) / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function SkillHeader({ skill, filesCount, actions }: { skill: SkillCatalogEntry; filesCount?: number; actions?: ReactNode }) {
  const tree = useSkillTree(skill.ref);
  const provenance = tree.data?.provenance;
  const repoHref = provenance?.repo
    ? serializeWorkspaceQuery({ lens: "repo", repo: provenance.repo, bot: null, turn: null, task: null, file: null, staged: null })
    : null;
  const age = relativeAge(provenance?.committed_at ?? null);
  const facts = [
    provenance?.repo,
    skill.source,
    provenance?.repo_path ? `${provenance.repo_path}/` : null,
    provenance?.commit ? provenance.commit.slice(0, 8) : null,
    age,
    skill.token_estimate != null ? `≈${formatTokens(skill.token_estimate)} tok` : null,
    `${filesCount ?? skill.file_count} ${(filesCount ?? skill.file_count) === 1 ? "file" : "files"}`,
  ].filter(Boolean);

  return (
    <header className="space-y-1.5 px-4 pb-3 pt-3.5">
      <div className="flex flex-wrap items-start gap-2">
        <h2 className="min-w-0 break-words text-title font-semibold text-white/92">{skill.name}</h2>
        <span className="mt-1 inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-caption text-white/55">
          <GitBranch className="h-3 w-3" aria-hidden />read-only · edited in git
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
        {actions}
        {repoHref && (
          <Link
            href={repoHref}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.04] px-2.5 text-caption text-white/75 transition-colors hover:bg-white/[0.08] hover:text-white/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 pointer-coarse:min-h-11"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden />Open in Repos
          </Link>
        )}
        </div>
      </div>
      {skill.description && <p className="text-body leading-relaxed text-white/65">{skill.description}</p>}
      <p className={clsx(MONO, "flex flex-wrap gap-x-2 text-caption text-white/40")}>
        {facts.map((fact, index) => (
          <span key={index}>{index > 0 && <span aria-hidden className="mr-2">·</span>}{fact}</span>
        ))}
        {skill.ref !== skill.name && <span><span aria-hidden className="mr-2">·</span>ref {skill.ref}</span>}
      </p>
      {tree.error && <p className="text-caption text-rose-200/80">Provenance unavailable: {errorText(tree.error)}</p>}
    </header>
  );
}

/** The skill's file tree, built through the shared path-tree renderer. */
export function SkillFileTree({
  files,
  activePath,
  onSelect,
}: {
  files: SkillFileNode[];
  activePath: string | null;
  onSelect: (path: string) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const nodes = useMemo(() => buildPathTree(files), [files]);
  const toggle = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <nav aria-label="Skill files" className="py-1">
      <PathTreeView
        nodes={nodes}
        groupKey="skill"
        collapsedPaths={collapsed}
        onToggle={toggle}
        fileKey={(file) => file.path}
        isActiveFile={activePath ? (file) => file.path === activePath : undefined}
        renderFile={(file, depth) => {
          const active = file.path === activePath;
          return (
            <button
              type="button"
              aria-current={active ? "true" : undefined}
              onClick={() => onSelect(file.path)}
              title={file.path}
              className={clsx(
                "flex min-h-8 w-full items-center gap-1.5 pr-2 text-left transition-colors pointer-coarse:min-h-11",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70",
                active ? "bg-white/[0.07]" : "hover:bg-white/[0.04]",
              )}
              style={{ paddingLeft: `${5 + depth * 10}px` }}
            >
              <FileTypeIcon path={file.path} className="h-[18px] w-[18px]" />
              <span className={clsx(MONO, "min-w-0 flex-1 truncate text-caption font-medium leading-5 text-white/85")}>
                {file.path.split("/").at(-1)}
              </span>
              <span className={clsx(MONO, "shrink-0 text-caption tabular-nums text-white/35")}>{formatBytes(file.size)}</span>
            </button>
          );
        }}
      />
    </nav>
  );
}

type ViewMode = "rendered" | "raw";

/** One file: Rendered/Raw for markdown, highlighted with line numbers otherwise. */
export function SkillFileView({ skillRef, path }: { skillRef: string; path: string | null }) {
  const file = useSkillFile(skillRef, path);
  const [mode, setMode] = useState<ViewMode>("rendered");
  const isMarkdown = !!path && /\.(md|markdown)$/i.test(path);
  const showRaw = !isMarkdown || mode === "raw";

  if (!path) return <PaneMessage>Pick a file to read it.</PaneMessage>;

  return (
    <div className="min-w-0">
      <div className="sticky top-0 z-10 flex min-h-10 items-center gap-2 border-b border-white/[0.06] bg-slate-950/85 px-3 py-1.5 backdrop-blur">
        <FileTypeIcon path={path} className="h-4 w-4" />
        <span className={clsx(MONO, "min-w-0 flex-1 truncate text-caption text-white/70")}>{path}</span>
        {file.data && <span className={clsx(MONO, "shrink-0 text-caption text-white/35")}>{formatBytes(file.data.size)}</span>}
        {isMarkdown && (
          <div role="group" aria-label="View" className="inline-flex shrink-0 gap-0.5 rounded-md border border-white/10 bg-white/[0.04] p-0.5">
            {(["rendered", "raw"] as const).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={mode === key}
                onClick={() => setMode(key)}
                className={clsx(
                  "min-h-7 rounded px-2 text-caption font-medium capitalize transition-colors pointer-coarse:min-h-11 pointer-coarse:min-w-11",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70",
                  mode === key ? "bg-white/15 text-white/90" : "text-white/55 hover:text-white/85",
                )}
              >
                {key}
              </button>
            ))}
          </div>
        )}
      </div>
      {file.isLoading && <PaneMessage>Loading {path}…</PaneMessage>}
      {file.error && (
        <PaneMessage tone="error">Can't show {path}: {errorText(file.error)}</PaneMessage>
      )}
      {file.data && (showRaw ? <NumberedSource text={file.data.text} path={path} /> : <RenderedMarkdown text={file.data.text} />)}
    </div>
  );
}

function RenderedMarkdown({ text }: { text: string }) {
  const { front, body } = splitFrontmatter(text);
  return (
    <div className="space-y-3 px-4 py-3">
      {front && (
        <pre className={clsx(MONO, "overflow-x-auto rounded-lg border border-white/[0.06] bg-black/30 px-3 py-2 text-caption leading-5 text-white/65")}>
          {front}
        </pre>
      )}
      <RichMarkdown content={body} htmlCards="compact" />
    </div>
  );
}

function NumberedSource({ text, path }: { text: string; path: string }) {
  const lines = useMemo(() => {
    const count = text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
    return Array.from({ length: Math.max(1, count) }, (_, index) => index + 1).join("\n");
  }, [text]);
  return (
    <div className={clsx(MONO, "flex min-w-0 text-caption leading-5")}>
      <pre aria-hidden className="select-none border-r border-white/[0.06] px-2.5 py-3 text-right text-white/25">{lines}</pre>
      <pre className="min-w-0 flex-1 overflow-x-auto px-3 py-3 text-white/80">
        <HighlightedCode code={text} filePath={path} />
      </pre>
    </div>
  );
}

export { SKILL_FILE };
