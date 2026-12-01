import removeMarkdown from "remove-markdown";

/** Display-only string transformation. Hosts clip live reasoning BEFORE this runs;
 * it never parses Markdown/HTML or changes the canonical reasoning string. */
export function reasoningPlainText(content: string): string {
  // Protect code/literal text from the package's deliberately broad prose rules.
  // Pick a marker absent from the input so user text cannot impersonate a slot.
  let marker = "";
  while (content.includes(marker)) marker += "";
  const literals: string[] = [];
  const protect = (text: string) => `${marker}${literals.push(text) - 1}`;
  let prose = content
    // Keep all code and indentation, including an unfinished streamed fence.
    .replace(/(^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n([\s\S]*?)(?:\n[ \t]{0,3}\2[ \t]*(?=\n|$)|$)/g,
      (_match, leading: string, _fence: string, code: string) => leading + protect(code))
    // Closed inline code or an unfinished code span at the streamed tail.
    .replace(/(`+)([^\n]*?)(?:\1(?!`)|$)/g, (_match, _ticks: string, code: string) => protect(code))
    .replace(/\\([*_`]+|[\\[\]{}()#+.!~>-])/g, (_match, literal: string) => protect(literal))
    // Angle-bracket text stays visible and is escaped by React, not discarded.
    .replace(/<[^\n>]*>/g, (literal) => protect(literal))
    .replace(/(?<!~)~(?!~)/g, (literal) => protect(literal));
  prose = removeMarkdown(prose, { stripListLeaders: false, throwError: true });
  // A live tail can end in an incomplete emphasis opener or begin after it.
  // Leave lone stars/underscores alone: they are common literal punctuation.
  prose = prose.replace(/(^|[\s([{])(?:\*{2,3}|_{2,3})(?=\S)/g, "$1")
    .replace(/(?:\*{2,3}|_{2,3})(?=$|[\s)\]},.!?:;])/g, "");
  // Short status snippets should occupy adjacent lines, not empty prose rows.
  // Keep a blank separator at indented blocks and their internal whitespace;
  // restore protected literals only afterwards so fenced/inline code stays exact.
  prose = prose.replace(/(\r?\n)(?:[ \t]*\r?\n)+/g, (gap, newline: string, offset: number, text: string) => {
    const end = offset + gap.length;
    const before = text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
    const after = text.slice(end, text.indexOf("\n", end) < 0 ? text.length : text.indexOf("\n", end));
    const indentedBefore = /^(?: {4}|\t).*\S/.test(before);
    const indentedAfter = /^(?: {4}|\t).*\S/.test(after);
    if (indentedBefore && indentedAfter) return gap;
    return indentedBefore || indentedAfter ? newline + newline : newline;
  });
  return prose.replace(new RegExp(`${marker}(\\d+)`, "g"), (_match, index: string) => literals[Number(index)]);
}
