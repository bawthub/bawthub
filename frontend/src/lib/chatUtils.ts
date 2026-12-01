import { mapOutsideCodeFences } from "./htmlCard/fences";
/**
 * Shared chat text-processing utilities.
 * Used by both the main ChatUI and the ProjectChat / agent task chat.
 */

/* ── Markdown detection ───────────────────────────────── */

/** Detect if content contains markdown syntax worth rendering. */
export function hasMarkdownSyntax(content: string): boolean {
  if (!content || content.length < 4) return false;
  return /^#{1,6}\s/m.test(content)          // headings
    || /\*\*[^*]+\*\*/.test(content)         // bold
    || /```/.test(content)                   // code blocks
    || /`[^`\n]+`/.test(content)             // inline code spans
    || /^\s*[-*]\s/m.test(content)           // unordered lists
    || /^\s*\d+\.\s/m.test(content)          // ordered lists
    || /^\s*>\s/m.test(content)              // blockquotes
    || /\[.+\]\(.+\)/.test(content)          // links
    || /^\s*\|.+\|/m.test(content);          // tables
}

/**
 * True when backtick usage is balanced enough that markdown rendering won't
 * mangle the text. Guards user messages: an odd/clustered run of backticks
 * makes react-markdown open code fences/spans it never cleanly closes, eating
 * the text between them. When this returns false, render the message as plain
 * text instead. Content with no backticks is trivially well-formed.
 */
export function hasWellFormedCodeSyntax(content: string): boolean {
  if (!content || !content.includes("`")) return true;
  // Fenced blocks: lines whose first non-space content is a run of 3+ backticks.
  // They must pair (open + close) — an odd count means an unterminated fence.
  const fenceLines = content.match(/^[ \t]*`{3,}/gm) ?? [];
  if (fenceLines.length % 2 !== 0) return false;
  // Strip balanced fenced regions so their inner backticks don't skew the
  // inline check below.
  const withoutFences = content.replace(
    /^[ \t]*`{3,}[^\n]*\n[\s\S]*?^[ \t]*`{3,}[^\n]*$/gm,
    "",
  );
  // Inline code spans pair equal-length backtick runs; an odd number of runs
  // leaves a span open. (Necessary condition — cheap and catches the mangling.)
  const runs = withoutFences.match(/`+/g) ?? [];
  return runs.length % 2 === 0;
}

/** Detect if content has wide markdown elements (code blocks, tables, long tokens). */
export function hasPotentiallyWideMarkdown(content: string): boolean {
  if (!content) return false;
  const hasCodeBlock = /```/.test(content);
  const hasMarkdownTable = /^\s*\|.+\|\s*$/m.test(content);
  const hasVeryLongToken = /\S{80,}/.test(content);
  return hasCodeBlock || hasMarkdownTable || hasVeryLongToken;
}

/* ── Emoji conversion ─────────────────────────────────── */

const SHORTCODE_EMOJI: Record<string, string> = {
  smile: "😄", grin: "😁", joy: "😂", sweat_smile: "😅",
  wink: "😉", blush: "😊", thinking: "🤔", neutral_face: "😐",
  confused: "😕", disappointed: "😞", cry: "😢", sob: "😭",
  angry: "😠", rage: "😡", heart: "❤️", broken_heart: "💔",
  thumbs_up: "👍", thumbs_down: "👎", clap: "👏", pray: "🙏",
  fire: "🔥", rocket: "🚀", tada: "🎉", wave: "👋",
  eyes: "👀", check: "✅", x: "❌", warning: "⚠️", hundred: "💯",
};

/** Emoji shortcodes/emoticons in prose; fenced code is left byte-for-byte (TASK-1546). */
export function emojiizeText(input: string): string {
  if (!input) return input;
  return mapOutsideCodeFences(input, emojiizeProse);
}

function emojiizeProse(input: string): string {
  if (!input) return input;

  let output = input;
  const emoticons: Array<[RegExp, string]> = [
    [/(^|\s)(:-?\))(?=\s|$)/g, "$1🙂"],
    [/(^|\s)(:-?\()(?=\s|$)/g, "$1🙁"],
    [/(^|\s)(;-?\))(?=\s|$)/g, "$1😉"],
    [/(^|\s)(:D|:-D|=D)(?=\s|$)/g, "$1😄"],
    [/(^|\s)(xD|XD)(?=\s|$)/g, "$1😆"],
    [/(^|\s)(:P|:-P|:p|:-p)(?=\s|$)/g, "$1😛"],
    [/(^|\s)(:O|:-O|:o|:-o)(?=\s|$)/g, "$1😮"],
    [/(^|\s)(:\||:-\|)(?=\s|$)/g, "$1😐"],
    [/(^|\s)(<3)(?=\s|$)/g, "$1❤️"],
  ];

  for (const [pattern, replacement] of emoticons) {
    output = output.replace(pattern, replacement);
  }

  output = output.replace(/:([a-z0-9_+-]+):/gi, (full, code: string) => {
    const key = code.toLowerCase();
    return SHORTCODE_EMOJI[key] || full;
  });

  return output;
}

/* ── Sanitization ─────────────────────────────────────── */

/** Strip leaked XML tool-call markup (e.g. xAI/Grok <xai:function_call> blocks). */
const XML_TOOL_CALL_RE = /<(?:xai:|anthropic_)?(?:function_call|tool_call|invoke)\b[^>]*>[\s\S]*?<\/(?:xai:|anthropic_)?(?:function_call|tool_call|invoke)>|<\/?(?:xai:|anthropic_)?(?:function_call|tool_call|invoke|parameter)\b[^>]*>/g;
const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const control = (start: number, end: number) => `${String.fromCharCode(start)}-${String.fromCharCode(end)}`;
const ANSI_ESCAPE_RE = new RegExp(`${ESC}(?:\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|[@-Z\\\\-_]|\\[[0-?]*[ -/]*[@-~])`, "g");
const DISALLOWED_CONTROL_RE = new RegExp(`[${control(0, 8)}${String.fromCharCode(11)}${String.fromCharCode(12)}${control(14, 31)}${control(127, 159)}]`, "g");

export function sanitizeMessageContent(input: string): string {
  if (!input) return input;
  const normalized = input
    .replace(/\r\n?/g, "\n")
    .replace(ANSI_ESCAPE_RE, "")
    .replace(DISALLOWED_CONTROL_RE, "");
  // Leaked tool-call XML is stripped from prose only: a fenced block (notably an
  // ```html-card source) may legitimately contain <invoke>/<parameter> elements.
  return mapOutsideCodeFences(normalized, (prose) => prose.replace(XML_TOOL_CALL_RE, ""));
}

/* ── Prepare content for rendering ────────────────────── */

/** Sanitize + emojify in one call. */
export function prepareContent(raw: string): string {
  return emojiizeText(sanitizeMessageContent(raw || ""));
}
