/**
 * Shared TTS text utilities.
 *
 * Single home for "make LLM text speakable" string logic, used by the
 * /api/chat/tts-prepare server route (regex stage of its pipeline).
 *
 * Pure string code, no React/Next imports — safe on both sides.
 */

/** Strip code blocks, markdown formatting, and HTML deterministically. */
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

/** Split text into sentence-sized chunks (~200 chars) for streaming TTS. */
export function splitIntoSpeechChunks(text: string, maxChunkLen = 200): string[] {
  if (text.length <= maxChunkLen) return [text];

  const chunks: string[] = [];
  const sentences = text.split(/(?<=[.!?])\s+/);
  let current = "";

  for (const sentence of sentences) {
    if (current && (current.length + sentence.length + 1) > maxChunkLen) {
      chunks.push(current.trim());
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current.trim()) chunks.push(current.trim());

  // Force-split oversized chunks at clause boundaries
  const result: string[] = [];
  for (const chunk of chunks) {
    if (chunk.length <= maxChunkLen * 1.5) {
      result.push(chunk);
    } else {
      const parts = chunk.split(/(?<=[,;:])\s+/);
      let sub = "";
      for (const part of parts) {
        if (sub && (sub.length + part.length + 1) > maxChunkLen) {
          result.push(sub.trim());
          sub = part;
        } else {
          sub = sub ? `${sub} ${part}` : part;
        }
      }
      if (sub.trim()) result.push(sub.trim());
    }
  }

  return result.filter(Boolean);
}
