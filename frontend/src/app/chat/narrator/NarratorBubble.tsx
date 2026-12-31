import { CoreMarkdown } from "@/lib/MarkdownRenderer";
import { useVoiceCallControls } from "../../voiceCallControls";
import { GutterRow } from "../GutterRow";
import type { MessageAuthor } from "../messageAuthor";
import type { Message } from "../messageTypes";
import { narratorName } from "./narratorLine";
// Styles: NarratorBubble.css, imported by globals.css.

/** TASK-4696: what Narrator said on a call, under the reply it told in short.
 *  While it talks, its words fill in as they are heard. */
export function NarratorBubble({ lines }: { lines: readonly Message[] }) {
  const line = useVoiceCallControls((s) => (s.voiceLine && lines.some(({ id }) => id === s.voiceLine!.id) ? s.voiceLine : null));
  const speaking = useVoiceCallControls((s) => s.botHeard) && !!line && !line.over && lines.at(-1)!.id === line.id;
  const sounding = useVoiceCallControls((s) => s.botSpeaking) && speaking;
  // Its saved words can be here before the last of them is heard.
  const texts = lines
    .map(({ id, content }) => (id === line?.id && line && (speaking || !content) ? line.text : content).trim())
    .filter(Boolean);
  if (!texts.length) return null;
  const now = speaking && line.text.trim() ? spokenNow(texts.pop()!) : null;
  const name = narratorName(lines.at(-1)!.id);
  return (
    <div role="group" aria-label={name} className="narrator-bubble" data-narrator={speaking ? "speaking" : "said"} data-sounding={sounding || undefined}>
      <div className="narrator-label">
        {speaking && <span className="narrator-meter" aria-hidden="true"><i /><i /><i /><i /><i /></span>}
        {name}{speaking && <small>Speaking</small>}
      </div>
      <div>
        {[...texts, now?.before].filter(Boolean).map((text, i) => (
          // A line can carry the link to what the call couldn't open itself (TASK-4746).
          APP_LINK.test(text!) ? <CoreMarkdown key={i} content={text!} /> : `${i ? " " : ""}${text}`
        ))}
        {now && <>{" "}<span className="narrator-now">{now.sentence}<span className="narrator-word">{now.word}</span></span></>}
      </div>
    </div>
  );
}

const APP_LINK = /\]\(\//;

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
