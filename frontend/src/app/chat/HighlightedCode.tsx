"use client";

import { useMemo } from "react";
import hljs from "highlight.js/lib/core";
import { highlightLanguages } from "@/lib/highlightConfig";

// Register the shared curated language set with this hljs core instance.
// Keep this list in sync via `highlightConfig.ts` (single source of truth).
for (const [name, fn] of Object.entries(highlightLanguages)) {
  hljs.registerLanguage(name, fn);
}

const EXT_MAP: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", pyi: "python",
  json: "json", jsonc: "json",
  css: "css", scss: "css", sass: "css",
  html: "xml", htm: "xml", xml: "xml", svg: "xml", vue: "xml",
  yaml: "yaml", yml: "yaml",
  sh: "bash", bash: "bash", zsh: "bash", env: "bash",
  sql: "sql",
  md: "markdown", mdx: "markdown",
  toml: "ini", ini: "ini", conf: "ini", cfg: "ini",
  diff: "diff", patch: "diff",
  prisma: "typescript",
  dockerfile: "bash",
};

/** Skip highlighting above this — avoids blocking the main thread on huge dumps. */
export const MAX_HIGHLIGHT_CHARS = 200_000;

/** Detection tries every language, so it reads only the start; the whole text is then highlighted once. */
const DETECT_CHARS = 4_000;

export function langFromPath(filePath: string | undefined): string | undefined {
  if (!filePath) return undefined;
  const base = filePath.split("/").pop()?.toLowerCase();
  if (base === "dockerfile" || base?.startsWith("dockerfile.")) return "bash";
  if (base === "makefile") return "bash";
  const ext = base?.includes(".") ? base.split(".").pop() : undefined;
  return ext ? EXT_MAP[ext] : undefined;
}

interface Props {
  code: string;
  language?: string;
  filePath?: string;
  autoDetect?: boolean;
  /** Still being written (a tool call's draft): plain text now, highlighted
   *  once when it is final, instead of re-parsing the whole text per draft. */
  drafting?: boolean;
}

export default function HighlightedCode({
  code,
  language,
  filePath,
  autoDetect = false,
  drafting = false,
}: Props) {
  const html = useMemo(() => {
    if (drafting || !code || code.length > MAX_HIGHLIGHT_CHARS) return null;
    try {
      let lang = language ?? langFromPath(filePath);
      if (autoDetect && !(lang && hljs.getLanguage(lang))) {
        const detected = hljs.highlightAuto(code.slice(0, DETECT_CHARS));
        if (code.length <= DETECT_CHARS) return detected.value;
        lang = detected.language;
      }
      if (lang && hljs.getLanguage(lang)) {
        return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
      }
    } catch {
      // fall through to plain text
    }
    return null;
  }, [code, language, filePath, autoDetect, drafting]);

  if (html == null) return <code className="hljs">{code}</code>;
  // HTML parsing turns a literal CR (CRLF) into LF; a character reference keeps it.
  // CR can only sit in hljs text runs, never inside its span tags.
  return <code className="hljs" dangerouslySetInnerHTML={{ __html: html.replace(/\r/g, "&#13;") }} />;
}
