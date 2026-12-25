import dynamic from "./lazyImport";
import type { MarkdownProps } from "./MarkdownRenderer";

/** RichMarkdown for the app shell, which most pages open without: the plain text shows until its code is here. */
export const LazyRichMarkdown = dynamic<MarkdownProps>(
  () => import("./MarkdownRenderer").then((m) => ({ default: m.RichMarkdown })),
  {
    preload: true,
    loading: ({ content, className = "" }) => (
      <div className={`min-w-0 max-w-full overflow-hidden whitespace-pre-wrap ${className}`}>{content}</div>
    ),
  },
);
