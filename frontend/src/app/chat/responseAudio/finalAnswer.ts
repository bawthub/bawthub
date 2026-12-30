/** What a reply's speaker reads (TASK-4750): the answer it sits under, not the
 *  lines the bot wrote while it worked. */
import { createContext } from "react";
import { stripMarkdownAndCode } from "@/lib/ttsText";
import type { TurnRenderItem } from "../turnModel";
import type { SpokenWord } from "../spokenWords";
import { LEAD_SEC, sentenceTimes } from "./sentenceTimes";

export interface FinalAnswer {
  text: string;
  /** What the reply said before it. */
  before: string;
  /** Which of the reply's bubbles it starts in. */
  bubble: number;
}

/** The text after the turn's last step, or the last text there is. */
export function finalAnswer(items: readonly TurnRenderItem[]): FinalAnswer {
  const step = items.findLastIndex(({ kind }) => kind === "toolrun" || kind === "question" || kind === "agentReport");
  const texts = items.flatMap((item, i) => (item.kind === "text" ? [{ text: item.text, after: i > step }] : []));
  const first = texts.findIndex((t) => t.after);
  const bubble = Math.max(0, first < 0 ? texts.length - 1 : first);
  const join = (part: typeof texts) => part.map((t) => t.text).join("\n\n");
  return { text: join(texts.slice(bubble)), before: join(texts.slice(0, bubble)), bubble };
}

/** The final answer of the turn around the speaker, as of the tap. */
export const FinalAnswerContext = createContext<(() => FinalAnswer) | null>(null);

/** Seconds into a recording of the whole reply where the answer starts. Null
 *  when the recording doesn't show it. */
export function answerStart({ before, text }: FinalAnswer, spoken: readonly SpokenWord[], duration: number | null): number | null {
  const words = (part: string) => stripMarkdownAndCode(part).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const earlier = words(before);
  if (!earlier.length) return null;
  const all = [...earlier, ...words(text)];
  if (!spoken.length && !duration) return null;
  const [, at] = sentenceTimes(all, [{ from: 0, to: earlier.length }, { from: earlier.length, to: all.length }], spoken, duration).starts;
  return at == null ? null : Math.max(0, at - LEAD_SEC);
}
