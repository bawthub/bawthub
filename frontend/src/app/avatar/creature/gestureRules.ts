import { subtitleWords } from "../AvatarSubtitles";

/**
 * What a phrase of the reply should look like on the body (TASK-3153). The
 * turn TTS has no word timings, so each cue carries the index of the word it
 * starts on; the engine fires it when the spoken-word estimate (the same pace
 * the subtitles use) reaches that word.
 */
export type GestureTag = "wave" | "agree" | "no" | "question" | "list" | "emphasis" | "think";

/** Each gesture's name in the Triggers list; the name alone plays it. */
export const GESTURE_NAMES: Record<GestureTag, string> = {
  wave: "Wave", agree: "Agree", no: "Disagree", question: "Question", list: "List", emphasis: "Emphasis", think: "Think",
};

/** The gesture a trigger's or a clip's name plays on a VRM avatar; null when it plays nothing. */
export function gestureFor(name: string): GestureTag | null {
  const n = name.trim().toLowerCase();
  const named = (Object.keys(GESTURE_NAMES) as GestureTag[]).find((tag) => GESTURE_NAMES[tag].toLowerCase() === n);
  if (named) return named;
  return /wave|hello|greet/.test(n) ? "wave"
    : /disagree/.test(n) ? "no"
      : /nod|yes|agree|acknowledg/.test(n) ? "agree"
        : /shake|no\b|angry|dismiss|annoyed/.test(n) ? "no"
          : /shrug|question|confus|thought|think/.test(n) ? "question"
            : /talk|argu|happy|cocky|gesture/.test(n) ? "emphasis" : null;
}

export interface GestureCue {
  /** Index into subtitleWords(reply) of the phrase's first word. */
  word: number;
  tag: GestureTag;
}

const GREETING = /^(hi|hello|hey|hiya|howdy|welcome|good (morning|afternoon|evening))\b/i;
const AGREE = /^(yes|yeah|yep|yup|sure|absolutely|exactly|definitely|of course|agreed|totally|correct|right on|great|perfect|nice)\b/i;
const NEGATE = /^(no|nope|nah|not really)\b|\b(don't|do not|never|can't|cannot|shouldn't|won't)\b/i;
const THINK = /^(hmm+|well|i think|i guess|maybe|perhaps|honestly|let me think|not sure)\b/i;
const LIST_ITEM = /^\s{0,3}([-*+•]|\d+[.)])\s+/;

function classify(sentence: string, isFirst: boolean, isListItem: boolean): GestureTag | null {
  const s = sentence.trim();
  if (!s) return null;
  if (isListItem) return "list";
  if (isFirst && GREETING.test(s)) return "wave";
  if (s.endsWith("?")) return "question";
  if (AGREE.test(s)) return "agree";
  if (NEGATE.test(s)) return "no";
  if (THINK.test(s)) return "think";
  if (s.endsWith("!")) return "emphasis";
  return null;
}

/**
 * Split a (possibly still streaming) markdown reply into phrases and tag each.
 * Only complete phrases are returned unless `final`, so a cue never changes
 * once emitted.
 */
export function gestureCues(reply: string, final = false): GestureCue[] {
  const cues: GestureCue[] = [];
  let word = 0;
  const lines = reply.split("\n");
  let first = true;
  lines.forEach((line, li) => {
    const lastLine = li === lines.length - 1;
    const isListItem = LIST_ITEM.test(line);
    // Sentences inside the line; keep the terminator with its sentence.
    const parts = line.match(/[^.!?]+([.!?]+["')\]]*|$)/g) ?? [];
    parts.forEach((part, pi) => {
      const words = subtitleWords(part).length;
      if (!words) return;
      const complete = final || !lastLine || /[.!?]["')\]]*\s*$/.test(part);
      if (complete) {
        const tag = classify(part, first, isListItem && pi === 0);
        if (tag) cues.push({ word, tag });
      }
      first = false;
      word += words;
    });
  });
  return cues;
}
