import { useId, useLayoutEffect, useRef, useState } from "react";
import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import { useVoiceCallControls } from "../../voiceCallControls";
import { GutterRow } from "../GutterRow";
import type { MessageAuthor } from "../messageAuthor";
import type { Message } from "../messageTypes";
import { narratorName } from "./narratorLine";
// Styles: NarratorBubble.css, imported by globals.css.

/** TASK-4696: what Narrator said on a call between two steps of the reply it told.
 *  While it talks, its words fill in as they are heard. It keeps to its last few
 *  lines, so a long telling never fills the chat (TASK-4865). */
export function NarratorBubble({ lines }: { lines: readonly Message[] }) {
  const line = useVoiceCallControls((s) => (s.voiceLine && lines.some(({ id }) => id === s.voiceLine!.id) ? s.voiceLine : null));
  const speaking = useVoiceCallControls((s) => s.botHeard) && !!line && !line.over && lines.at(-1)!.id === line.id;
  const sounding = useVoiceCallControls((s) => s.botSpeaking) && speaking;
  const words = useRef<HTMLDivElement>(null);
  const wordsId = useId();
  const [open, setOpen] = useState(false);
  // Its saved words can be here before the last of them is heard.
  const texts = lines
    .map(({ id, content }) => (id === line?.id && line && (speaking || !content) ? line.text : content).trim())
    .filter(Boolean);
  const blank = !texts.length;
  const long = useLongerThanShown(words, blank);
  if (blank) return null;
  const now = speaking && line.text.trim() ? spokenNow(texts.pop()!) : null;
  const name = narratorName(lines.at(-1)!.id);
  return (
    <div role="group" aria-label={name} className="narrator-bubble" data-narrator={speaking ? "speaking" : "said"} data-sounding={sounding || undefined}>
      <div className="narrator-label">
        {speaking && <span className="narrator-meter" aria-hidden="true"><i /><i /><i /><i /><i /></span>}
        {name}{speaking && <small>Speaking</small>}
        {long && (
          <button type="button" className="narrator-more" aria-expanded={open} aria-controls={wordsId} onClick={() => setOpen(!open)}>
            {open ? "Show less" : "Show all"}
          </button>
        )}
      </div>
      <div id={wordsId} className="narrator-words" data-open={open || undefined}>
        <div ref={words}>
          {[...texts, now?.before].filter(Boolean).map((text, i) => (
            // A line can carry the link to what the call couldn't open itself (TASK-4746).
            APP_LINK.test(text!) ? <CoreMarkdown key={i} content={text!} /> : `${i ? " " : ""}${text}`
          ))}
          {now && <>{" "}<span className="narrator-now">{now.sentence}<span className="narrator-word">{now.word}</span></span></>}
        </div>
      </div>
    </div>
  );
}

const APP_LINK = /\]\(\//;

/** Whether there is more than the box shows closed (its CSS `--shown` lines). */
function useLongerThanShown(words: React.RefObject<HTMLElement | null>, blank: boolean): boolean {
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const text = words.current;
    if (!text) return;
    const measure = () => {
      const style = getComputedStyle(text);
      const shown = parseFloat(style.lineHeight) * Number(style.getPropertyValue("--shown"));
      setLong(text.offsetHeight > shown + 2);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [words, blank]);
  return long;
}

/** Narrator's words with no reply above them, in line with where one would be. */
export function NarratorRow({ lines, author }: { lines: readonly Message[]; author: MessageAuthor }) {
  return (
    <div className="flex justify-start">
      <div className="w-full max-w-[96%]">
        <GutterRow showAvatar={false} author={author} isSelf={false} palette={null}><NarratorBubble lines={lines} /></GutterRow>
      </div>
    </div>
  );
}

/** The sentence being said and its last word, the one being heard. */
export function spokenNow(text: string): { before: string; sentence: string; word: string } {
  const word = /\S+$/.exec(text)?.[0] ?? "";
  const said = text.slice(0, text.length - word.length);
  let start = 0;
  for (const end of said.matchAll(/(?:(?<!\d)\.|[!?。！？])[*_"'”’)\]]*\s+/g)) start = end.index + end[0].length;
  return { before: said.slice(0, start).trimEnd(), sentence: said.slice(start), word };
}
