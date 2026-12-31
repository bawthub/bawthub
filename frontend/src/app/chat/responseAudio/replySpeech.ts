/**
 * When each word of a spoken reply is said (TASK-4196), on the clock of the
 * audio this tab plays. Live turns get it from the voice socket, saved replies
 * from a chunk inside their WAV file.
 */
import type { SpokenWord } from "../spokenWords";

export interface ReplySpeech {
  words: SpokenWord[];
  /** All of its audio is here. Only a read of a finished text knows; a turn may speak again. */
  done?: boolean;
  /** This tab got all of it: from the first word on, until the server said it was
   *  done. An error or a lost connection leaves it false, so it is read again. */
  whole: boolean;
}

/** Length of one audio frame, at most: `t` is the time at a frame's end. */
const FRAME_SEC = 0.08;

class TurnSpeech implements ReplySpeech {
  words: SpokenWord[] = [];
  /** Part of it never reached this tab: joined midway, or the connection dropped. */
  private missing = false;
  private finished = false;
  /** Seconds of this turn's audio sent to this tab. */
  private received = 0;
  /** Adds up to this tab's clock; the server's restarts when a turn speaks again. */
  private base = 0;
  /** A (re)start: the next audio frame says where the server's clock is. */
  private syncing = true;
  private early: SpokenWord[] = [];

  get whole(): boolean {
    return this.finished && !this.missing;
  }

  frame(msg: SpeechFrame): void {
    if (msg.type === "turn_start") {
      // Started over without a done: what was said in between is lost.
      if (this.received && !this.finished) this.missing = true;
      this.finished = false;
      this.syncing = true;
    } else if (msg.type === "done") {
      this.finished = !msg.cancelled;
    } else if (msg.type === "word" && typeof msg.text === "string" && typeof msg.at === "number") {
      const word: SpokenWord = { text: msg.text, at: msg.at, ...(msg.estimated ? { estimated: true } : {}) };
      if (this.syncing) this.early.push(word);
      else this.add(word);
    } else if (msg.type === "audio" && typeof msg.t === "number") {
      if (this.syncing) this.sync(msg.t);
      this.received = this.base + msg.t;
    }
  }

  private sync(t: number): void {
    const missed = Math.max(0, t - FRAME_SEC);
    if (!this.received && missed > 0.25) this.missing = true; // joined midway
    this.base = this.received - (missed > 0.25 ? missed : 0);
    this.syncing = false;
    for (const word of this.early.splice(0)) this.add(word);
  }

  private add(word: SpokenWord): void {
    const at = word.at + this.base;
    if (at >= -0.05) this.words.push({ ...word, at: Math.max(0, at) });
  }
}

export interface SpeechFrame {
  type?: string;
  turn_id?: string;
  t?: unknown;
  text?: unknown;
  at?: unknown;
  estimated?: unknown;
  /** On "done": it was stopped, not read to its end. */
  cancelled?: unknown;
}

const turns = new Map<string, TurnSpeech>();
const TURN_LIMIT = 12;

/** Every frame of the voice socket, also of turns still waiting to be heard. */
export function noteSpeechFrame(msg: SpeechFrame): void {
  if (!msg.turn_id) return;
  let turn = turns.get(msg.turn_id);
  if (!turn) {
    if (msg.type !== "turn_start" && msg.type !== "word" && msg.type !== "audio") return;
    turns.set(msg.turn_id, (turn = new TurnSpeech()));
    if (turns.size > TURN_LIMIT) turns.delete(turns.keys().next().value as string);
  }
  turn.frame(msg);
}

export function spokenTurn(turnId: string): ReplySpeech | undefined {
  return turns.get(turnId);
}

const WORDS_CHUNK = "bhwd";
const FIRST_READ = 32 * 1024;
const LONGEST_WORDS = 128 * 1024;

/** The word times in the start of a WAV file: null when it has none, or how
 *  many bytes to read when they run past this part. */
export function wavWords(bytes: ArrayBuffer): SpokenWord[] | number | null {
  const view = new DataView(bytes);
  const name = (at: number) => String.fromCharCode(...new Uint8Array(bytes, at, 4));
  if (bytes.byteLength < 12 || name(0) !== "RIFF" || name(8) !== "WAVE") return null;
  for (let at = 12; at + 8 <= bytes.byteLength;) {
    const id = name(at);
    const end = at + 8 + view.getUint32(at + 4, true);
    if (id === "data") return null;
    if (id === WORDS_CHUNK) {
      if (end > bytes.byteLength) return end;
      try {
        const raw: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, at + 8, end - at - 8)));
        if (!Array.isArray(raw)) return null;
        return raw.filter((w): w is SpokenWord => typeof w?.text === "string" && typeof w?.at === "number");
      } catch {
        return null;
      }
    }
    at = end + (end % 2);
  }
  return null;
}

/** A saved reply's word times. Empty for one saved before they were kept. */
export async function fetchSavedWords(url: string, fetchImpl: typeof fetch = fetch): Promise<SpokenWord[]> {
  const read = async (size: number) => {
    const res = await fetchImpl(url, { headers: { Range: `bytes=0-${size - 1}` } });
    return res.ok ? wavWords(await res.arrayBuffer()) : null;
  };
  try {
    let found = await read(FIRST_READ);
    if (typeof found === "number" && found <= LONGEST_WORDS) found = await read(found);
    return Array.isArray(found) ? found : [];
  } catch {
    return []; // the audio still plays; sentences go by length instead
  }
}
