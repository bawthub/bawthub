/** Message text as one plain line, for a folded reply's preview. What is read
 *  aloud is cleaned by the voice service (`speech_text`), not here. */
export function stripMarkdownAndCode(text: string): string {
  let out = text;

  // Remove code blocks — replace with short note
  out = out.replace(/```[\w]*\n?([\s\S]*?)```/g, (_match, code: string) => {
    const lines = code.trim().split("\n").length;
    return lines > 3
      ? " (a code example was here) "
      : " (a short code snippet was here) ";
  });

  // Remove inline code backticks but keep the words
  out = out.replace(/`([^`]+)`/g, "$1");

  // Remove images
  out = out.replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt: string) =>
    alt ? alt : ""
  );

  // Convert links to just the label
  out = out.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");

  // Remove markdown headers
  out = out.replace(/^#{1,6}\s+/gm, "");

  // Remove horizontal rules
  out = out.replace(/^[-*_]{3,}\s*$/gm, "");

  // Remove bold/italic markers
  out = out.replace(/\*\*\*([^*]+)\*\*\*/g, "$1");
  out = out.replace(/\*\*([^*]+)\*\*/g, "$1");
  out = out.replace(/(?<!\w)\*([^*]+)\*(?!\w)/g, "$1");
  out = out.replace(/__([^_]+)__/g, "$1");
  out = out.replace(/(?<!\w)_([^_]+)_(?!\w)/g, "$1");

  // Remove blockquote markers
  out = out.replace(/^>\s?/gm, "");

  // Remove bullet/list markers
  out = out.replace(/^\s*[-*+]\s+/gm, "");
  out = out.replace(/^\s*\d+\.\s+/gm, "");

  // Remove HTML tags
  out = out.replace(/<[^>]+>/g, "");

  // Collapse newlines
  out = out.replace(/\n{2,}/g, ". ");
  out = out.replace(/\n/g, " ");

  // Collapse whitespace
  out = out.replace(/\s{2,}/g, " ");

  // Clean double periods
  out = out.replace(/\.{2,}/g, ".");
  out = out.replace(/\.\s*\./g, ".");
  // ...and the "!." / "?." artifacts the newline→period collapse creates
  // right after real terminal punctuation.
  out = out.replace(/([!?])\./g, "$1");

  return out.trim();
}
