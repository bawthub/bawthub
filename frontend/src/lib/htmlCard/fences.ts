/**
 * Fence-aware text preparation (TASK-1546).
 *
 * Prose treatments (leaked tool-call XML stripping, emoji shortcodes) used to
 * run over the whole message, so code fences — and especially ```html-card
 * sources containing elements like <invoke> or text like :smile: — were
 * silently rewritten before the renderer saw them. These helpers split raw
 * text into prose and fenced-code segments (CommonMark fence rules: up to 3
 * spaces of indentation, ``` or ~~~ of length >= 3, closed by the same
 * character at least as long; an unclosed fence runs to EOF) so callers can
 * transform only the prose.
 */

const OPEN_FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

export interface TextSegment {
  text: string;
  code: boolean;
}

/** Split `text` into alternating prose / fenced-code segments, preserving every byte. */
export function splitCodeFences(text: string): TextSegment[] {
  if (!text) return [];
  const segments: TextSegment[] = [];
  const lines = text.split(/(?<=\n)/);
  let prose = "";
  let code = "";
  let fence: { char: string; len: number } | null = null;

  for (const line of lines) {
    const bare = line.replace(/\r?\n$/, "");
    if (!fence) {
      const open = OPEN_FENCE_RE.exec(bare);
      // A backtick fence's info string may not itself contain a backtick.
      if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
        if (prose) segments.push({ text: prose, code: false });
        prose = "";
        fence = { char: open[1][0], len: open[1].length };
        code = line;
        continue;
      }
      prose += line;
      continue;
    }
    code += line;
    const close = new RegExp(`^ {0,3}(\\${fence.char}{${fence.len},})[ \\t]*$`).exec(bare);
    if (close) {
      segments.push({ text: code, code: true });
      code = "";
      fence = null;
    }
  }
  if (fence) segments.push({ text: code, code: true });
  else if (prose) segments.push({ text: prose, code: false });
  return segments;
}

/** Apply `transform` to prose only; fenced code passes through byte-for-byte. */
export function mapOutsideCodeFences(text: string, transform: (prose: string) => string): string {
  if (!text) return text;
  // Fast path: no possible fence opener.
  if (!text.includes("```") && !text.includes("~~~")) return transform(text);
  return splitCodeFences(text)
    .map((segment) => (segment.code ? segment.text : transform(segment.text)))
    .join("");
}
