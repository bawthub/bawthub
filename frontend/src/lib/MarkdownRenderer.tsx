"use client";

import React, { createContext, useContext, useId, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import { reasoningPlainText } from "./reasoningPlainText";
import { copyToClipboard } from "./clipboard";
import { audioUploadPath } from "./uploadUrls";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";
import { rehypeHighlightCurated } from "./highlightConfig";
import MermaidDiagram from "./MermaidDiagram";
import { HtmlCard, type HtmlCardPresentation } from "./htmlCard/HtmlCard";
import { isFenceClosed, parseCardStyles, parseCardTitle } from "./htmlCard/document";
import { markdownUrlTransform, TASK_REFERENCE_PROTOCOL } from "./markdownPolicy";
import { isOrdinaryTaskLinkActivation, taskRefFromLink } from "./taskLink";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import { openArtifactPopup } from "@/lib/openArtifactPopup";
import { artifactIdFromLink, playgroundArtifactPath } from "./playgroundPath";

type MarkdownComponents = NonNullable<React.ComponentProps<typeof ReactMarkdown>["components"]>;
type MarkdownPlugin = NonNullable<React.ComponentProps<typeof ReactMarkdown>["remarkPlugins"]>[number];

type MarkdownNode = {
  type?: string;
  value?: string;
  url?: string;
  ordered?: boolean | null;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: MarkdownNode[];
};

export interface MarkdownProps {
  content: string;
  className?: string;
  /** Overrides the default task-link behavior with a host-owned button action. */
  onTaskReference?: (shortId: string) => void;
  /** Fenced ```html-card policy for this host (TASK-1546). Default `source`:
   * an unclassified host never executes by accidental inheritance. */
  htmlCards?: HtmlCardPolicy;
  /** True while `content` is still growing; a fence closing exactly at the end
   * of streaming text stays provisional until a newline or completion. */
  streaming?: boolean;
}

/** Text from an outside website. Nothing in it runs, loads or acts as the app. */
export interface ExternalMarkdownProps {
  content: string;
  className?: string;
  /** The page the text came from; its relative links resolve against it. */
  baseUrl?: string;
}

export type HtmlCardPolicy = "source" | HtmlCardPresentation;

interface HtmlCardHost {
  policy: HtmlCardPolicy;
  content: string;
  streaming: boolean;
}

const HtmlCardHostContext = createContext<HtmlCardHost>({ policy: "source", content: "", streaming: false });

const TASK_REFERENCE_RE = /\bTASK-\d+\b/g;
const TASK_REFERENCE_TEST_RE = /\bTASK-\d+\b/;
const BLOCKED_TASK_REFERENCE_PARENTS = new Set(["code", "inlineCode", "link", "image", "html"]);

function extractTextFromCode(children: unknown): string {
  if (typeof children === "string") return children;
  if (typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(extractTextFromCode).join("");
  if (React.isValidElement<{ children?: unknown }>(children)) {
    return extractTextFromCode(children.props.children);
  }
  return "";
}

function splitTaskReferences(value: string): MarkdownNode[] {
  const nodes: MarkdownNode[] = [];
  let lastIndex = 0;

  for (const match of value.matchAll(TASK_REFERENCE_RE)) {
    const index = match.index ?? 0;
    if (index > lastIndex) nodes.push({ type: "text", value: value.slice(lastIndex, index) });
    nodes.push({
      type: "link",
      url: `${TASK_REFERENCE_PROTOCOL}${match[0]}`,
      children: [{ type: "text", value: match[0] }],
    });
    lastIndex = index + match[0].length;
  }

  if (lastIndex < value.length) nodes.push({ type: "text", value: value.slice(lastIndex) });
  return nodes.length > 0 ? nodes : [{ type: "text", value }];
}

/** A bare "4." is an answer, not a list with one empty item: show it as written. */
function remarkBareNumbers() {
  return (tree: MarkdownNode, file: { value: unknown }) => {
    tree.children = tree.children?.map((node) => {
      const { start, end } = node.position ?? {};
      const items = node.type === "list" && node.ordered ? node.children : undefined;
      if (items?.length !== 1 || items[0].children?.length || start?.offset == null) return node;
      const value = String(file.value).slice(start.offset, end?.offset).trim();
      return { type: "paragraph", children: [{ type: "text", value }] };
    });
  };
}

/** Shared remark transform for product-native TASK-NNN references. */
function remarkTaskReferences() {
  return (tree: MarkdownNode) => {
    const visit = (node: MarkdownNode) => {
      if (!node.children || BLOCKED_TASK_REFERENCE_PARENTS.has(node.type ?? "")) return;

      node.children = node.children.flatMap((child) => {
        if (child.type === "text" && child.value && TASK_REFERENCE_TEST_RE.test(child.value)) {
          return splitTaskReferences(child.value);
        }
        visit(child);
        return child;
      });
    };

    visit(tree);
  };
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    if (!(await copyToClipboard(text ?? ""))) {
      console.error("Copy failed");
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="absolute right-1.5 top-1.5 rounded-md bg-white/5 p-1 text-white/30 opacity-0 transition-all hover:bg-white/15 hover:text-white/80 group-hover:opacity-100 hover-reveal"
      aria-label="Copy code"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

function mermaidSource(children: unknown): string | null {
  const child = Array.isArray(children) ? children[0] : children;
  if (
    React.isValidElement<{ className?: string; children?: unknown }>(child) &&
    /(?:^|\s)(?:language-|lang-)mermaid(?:\s|$)/.test(child.props.className ?? "")
  ) {
    return extractTextFromCode(child.props.children);
  }
  return null;
}

type HastNode = {
  type?: string;
  tagName?: string;
  properties?: { className?: unknown };
  data?: { meta?: string | null };
  position?: { start?: { offset?: number }; end?: { offset?: number } };
  children?: HastNode[];
};

/** The fenced code element under a <pre> if it is an exact `html-card` fence. */
function htmlCardCode(node: HastNode | undefined): HastNode | null {
  const code = node?.children?.find((child) => child.type === "element" && child.tagName === "code");
  const classes = code?.properties?.className;
  const list = Array.isArray(classes) ? classes.map(String) : typeof classes === "string" ? classes.split(/\s+/) : [];
  return code && list.includes("language-html-card") ? code : null;
}

function HtmlCardBlock({ node, children }: { node?: HastNode; children: React.ReactNode }) {
  const host = useContext(HtmlCardHostContext);
  const code = htmlCardCode(node);
  const start = node?.position?.start?.offset;
  const end = node?.position?.end?.offset;
  // Executable source comes from the raw message text, never from highlighted children.
  if (!code || host.policy === "source" || start === undefined || end === undefined) {
    return <PlainCodeBlock>{children}</PlainCodeBlock>;
  }
  const fence = host.content.slice(start, end);
  const after = host.content.slice(end);
  const closed = isFenceClosed(fence, /^\r?\n/.test(after), !host.streaming || after.length > 0);
  // A completed but unclosed fence (or one nested in a container whose prefixes
  // break the raw-source check) is source-only: never execute at EOF.
  if (!closed && !host.streaming) return <PlainCodeBlock>{children}</PlainCodeBlock>;
  const body = fence.replace(/\r\n?/g, "\n").split("\n").slice(1, closed ? -1 : undefined).join("\n");
  return (
    <HtmlCard
      source={body}
      title={parseCardTitle(code.data?.meta)}
      styles={parseCardStyles(code.data?.meta)}
      presentation={host.policy}
      readiness={closed ? "ready" : "receiving"}
    />
  );
}

function PlainCodeBlock({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative group my-2">
      <CodeBlockPre>{children}</CodeBlockPre>
      <CopyButton text={extractTextFromCode(children)} />
    </div>
  );
}

/** A fence with no language has no class either, so only its `pre` tells it
 *  apart from inline code. */
const InCodeBlock = createContext(false);

function CodeBlockPre({ children }: { children?: React.ReactNode }) {
  return <pre className="md-pre"><InCodeBlock.Provider value={true}>{children}</InCodeBlock.Provider></pre>;
}

function MarkdownCode({ className, children }: { className?: string; children?: React.ReactNode }) {
  const inBlock = useContext(InCodeBlock);
  return <code className={className || (inBlock ? undefined : "md-inline-code")}>{children}</code>;
}

const baseComponents: MarkdownComponents = {
  code: ({ className, children }) => <MarkdownCode className={className}>{children}</MarkdownCode>,
  p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
  blockquote: ({ children }) => <blockquote className="md-blockquote">{children}</blockquote>,
  h1: ({ children }) => <h1 className="md-h1">{children}</h1>,
  h2: ({ children }) => <h2 className="md-h2">{children}</h2>,
  h3: ({ children }) => <h3 className="md-h3">{children}</h3>,
  hr: () => <hr className="md-hr" />,
  ul: ({ children }) => <ul className="md-ul">{children}</ul>,
  ol: ({ children, start }) => <ol className="md-ol" start={start}>{children}</ol>,
  li: ({ children }) => <li className="md-li">{children}</li>,
};

const coreComponents: MarkdownComponents = {
  ...baseComponents,
  pre: ({ children }) => <CodeBlockPre>{children}</CodeBlockPre>,
  img: ({ alt }) => <span className="text-white/45">{alt ? `[Image: ${alt}]` : "[Image]"}</span>,
};

const richComponents: MarkdownComponents = {
  ...baseComponents,
  pre: ({ children, node }) => {
    const diagram = mermaidSource(children);
    if (diagram !== null) return <MermaidDiagram code={diagram} />;
    if (htmlCardCode(node as HastNode | undefined)) {
      return <HtmlCardBlock node={node as HastNode}>{children}</HtmlCardBlock>;
    }
    return <PlainCodeBlock>{children}</PlainCodeBlock>;
  },
  table: ({ children }) => (
    <div className="md-table-wrap">
      <table className="md-table">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="md-th">{children}</th>,
  td: ({ children }) => <td className="md-td">{children}</td>,
  img: ({ src, alt }) => {
    if (!src) return null;
    return <img src={src} alt={alt || ""} className="md-img" loading="lazy" referrerPolicy="no-referrer" />;
  },
};

const externalComponents: MarkdownComponents = {
  ...richComponents,
  pre: ({ children }) => <PlainCodeBlock>{children}</PlainCodeBlock>,
  img: coreComponents.img,
};

/** A page's own relative link means its site, never a path in this app. */
function externalHref(href: string | undefined, baseUrl: string | undefined): string | undefined {
  if (!href) return undefined;
  if (/^(?:https?:|mailto:)/i.test(href)) return href;
  try {
    const url = new URL(href, baseUrl);
    return /^https?:$/.test(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function externalLink(baseUrl: string | undefined): MarkdownComponents["a"] {
  return function ExternalLink({ href, children }) {
    const target = externalHref(href, baseUrl);
    return target
      ? <a href={target} className="md-link" target="_blank" rel="noopener noreferrer">{children}</a>
      : <>{children}</>;
  };
}

/** TASK-3034: a bot's link to an artifact it sent opens it over this page (no
 * new tab, which in the phone app would leave it for a browser). */
function PlaygroundArtifactLink({ id, children }: { id: string; children?: React.ReactNode }) {
  return (
    <a
      href={playgroundArtifactPath(id)}
      className="md-link"
      onClick={(event) => {
        if (!isOrdinaryTaskLinkActivation(event)) return;
        event.stopPropagation();
        if (openArtifactPopup(id, event.currentTarget)) event.preventDefault();
      }}
    >
      {children}
    </a>
  );
}

/** An uploaded sound plays where it is linked: a new tab may have no session
 *  (the phone app hands it to a browser), so it could only show an error. */
function AudioLink({ src, children }: { src: string; children?: React.ReactNode }) {
  const labelId = useId();
  return (
    <span className="my-1 block min-w-0" onClick={(event) => event.stopPropagation()}>
      <span id={labelId} className="block">{children}</span>
      <audio controls aria-labelledby={labelId} preload="none" src={src} className="h-9 w-[28rem] max-w-full" />
    </span>
  );
}

function taskAwareComponents(
  components: MarkdownComponents,
  onTaskReference?: (shortId: string) => void,
): MarkdownComponents {
  return {
    ...components,
    a: ({ href, children }) => {
      if (href?.startsWith(TASK_REFERENCE_PROTOCOL) && onTaskReference) {
        const shortId = href.slice(TASK_REFERENCE_PROTOCOL.length);
        return (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onTaskReference(shortId);
            }}
            className="font-mono text-sky-400/80 hover:text-sky-300 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
          >
            {children}
          </button>
        );
      }
      // Both historical and streaming assistant messages use this renderer.
      // Bare task references become real quicklinks even when no host callback
      // was supplied. Keep href for copy/open-in-new-tab; intercept only an
      // ordinary activation of a known first-party task destination.
      const taskHref = href?.startsWith(TASK_REFERENCE_PROTOCOL)
        ? `/tasks/tasks/${encodeURIComponent(href.slice(TASK_REFERENCE_PROTOCOL.length))}`
        : href;
      const audioSrc = href ? audioUploadPath(href) : null;
      if (audioSrc) return <AudioLink src={audioSrc}>{children}</AudioLink>;
      const artifactId = taskHref ? artifactIdFromLink(taskHref) : null;
      if (artifactId) return <PlaygroundArtifactLink id={artifactId}>{children}</PlaygroundArtifactLink>;
      const taskRef = taskHref && taskRefFromLink(
        taskHref,
        typeof window === "undefined" ? undefined : window.location.href,
      );
      return (
        <a
          href={taskHref}
          className="md-link"
          target="_blank"
          rel="noopener noreferrer"
          onClick={taskRef ? (event) => {
            if (!isOrdinaryTaskLinkActivation(event)) return;
            event.preventDefault();
            event.stopPropagation();
            useTaskModalStore.getState().openTask(taskRef);
          } : undefined}
        >
          {children}
        </a>
      );
    },
  };
}

// Module-level plugin lists: stable identities so a re-render never hands
// react-markdown "new" plugins.
type MarkdownVariant = "rich" | "core" | "external";

const VARIANTS: Record<MarkdownVariant, {
  remark: MarkdownPlugin[];
  rehype: MarkdownPlugin[];
  components: MarkdownComponents;
}> = {
  rich: {
    remark: [remarkGfm, remarkBareNumbers as MarkdownPlugin, remarkTaskReferences as MarkdownPlugin],
    rehype: [rehypeHighlightCurated as MarkdownPlugin],
    components: richComponents,
  },
  core: {
    remark: [remarkBareNumbers as MarkdownPlugin, remarkTaskReferences as MarkdownPlugin],
    rehype: [],
    components: coreComponents,
  },
  external: {
    remark: [remarkGfm, remarkBareNumbers as MarkdownPlugin],
    rehype: [rehypeHighlightCurated as MarkdownPlugin],
    components: externalComponents,
  },
};

// Memoized (TASK-1238): react-markdown re-parses the whole document on every
// render, so an unmemoized surface re-parsed unchanged messages whenever any
// ancestor re-rendered (e.g. each streaming store update). With stable props
// (content/className/onTaskReference) the parse is skipped entirely.
const MarkdownSurface = React.memo(function MarkdownSurface({
  content,
  className,
  onTaskReference,
  htmlCards = "source",
  streaming = false,
  variant,
  baseUrl,
}: MarkdownProps & { variant: MarkdownVariant; baseUrl?: string }) {
  const config = VARIANTS[variant];
  const cardHost = useMemo(
    () => ({ policy: variant === "rich" ? htmlCards : "source" as const, content, streaming }),
    [variant, htmlCards, content, streaming],
  );
  const components = useMemo(
    () => variant === "external"
      ? { ...config.components, a: externalLink(baseUrl) }
      : taskAwareComponents(config.components, onTaskReference),
    [variant, baseUrl, onTaskReference, config],
  );

  if (!content) return null;

  return (
    <div className={className ? `min-w-0 max-w-full overflow-hidden ${className}` : "min-w-0 max-w-full overflow-hidden"}>
      <HtmlCardHostContext.Provider value={cardHost}>
        <ReactMarkdown
          remarkPlugins={config.remark}
          rehypePlugins={config.rehype}
          urlTransform={markdownUrlTransform}
          components={components}
        >
          {content}
        </ReactMarkdown>
      </HtmlCardHostContext.Provider>
    </div>
  );
});

/** Full chat-grade Markdown: GFM, highlighting, copy controls, images, tables, and Mermaid. */
export const RichMarkdown = React.memo(function RichMarkdown(props: MarkdownProps) {
  return <MarkdownSurface {...props} variant="rich" />;
});

/** Text from an outside website: rich formatting, but images stay as their
 * names, diagrams and cards stay as source, and links never act inside the app. */
export const ExternalMarkdown = React.memo(function ExternalMarkdown(props: ExternalMarkdownProps) {
  return <MarkdownSurface {...props} variant="external" />;
});

/** Lightweight CommonMark: prose, headings, emphasis, lists, links, blockquotes, and plain code. */
export const CoreMarkdown = React.memo(function CoreMarkdown(props: MarkdownProps) {
  return <MarkdownSurface {...props} variant="core" />;
});

/** Reasoning strips display syntax into escaped text, never Markdown/HTML nodes.
 * Live hosts own display bounds; completed disclosure keeps the entire text. */
export const ReasoningText = React.memo(function ReasoningText({
  content,
  className = "",
}: Pick<MarkdownProps, "content" | "className">) {
  if (!content) return null;
  return <div className={`min-w-0 max-w-full whitespace-pre-wrap [overflow-wrap:anywhere] ${className}`}>{reasoningPlainText(content)}</div>;
});
