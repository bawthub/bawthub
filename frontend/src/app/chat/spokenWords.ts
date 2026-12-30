/** TASK-3223: which words of a spoken turn the listener has heard. The turn
 *  TTS sends each word's start on the turn's audio clock (`word` frames) and
 *  the audio received so far (`t` on each audio frame); what is still
 *  buffered has not been heard yet. */

export type SpokenWord = {
  text: string;
  at: number;
  /** Spread by length because the voice gives no times: right to a sentence, not to a word. */
  estimated?: boolean;
};

/** Words whose start the played audio has reached. `audioEnd` is the turn
 *  audio received so far and `buffered` what is still waiting to play. */
export function spokenText(words: SpokenWord[], audioEnd: number, buffered: number): string {
  const played = audioEnd - buffered;
  const out: string[] = [];
  for (const w of words) {
    if (w.at > played) break;
    out.push(w.text.trim());
  }
  return out.filter(Boolean).join(" ");
}

/** One turn's word timings and audio received. */
export class TurnWords {
  private words: SpokenWord[] = [];
  private audioEnd = 0;

  reset(): void {
    this.words = [];
    this.audioEnd = 0;
  }

  /** Feed one TTS frame. While `stopped`, only a new turn_start counts; a
   *  stall-reopened turn keeps its words (it has no turn_start). */
  frame(msg: { type?: string; t?: unknown; text?: unknown; at?: unknown }, stopped = false): void {
    if (msg.type === "turn_start") this.reset();
    else if (stopped) return;
    else if (msg.type === "audio" && typeof msg.t === "number") this.audioEnd = msg.t;
    else if (msg.type === "word" && typeof msg.text === "string" && typeof msg.at === "number") {
      this.words.push({ text: msg.text, at: msg.at });
    }
  }

  /** Heard text, or null when the voice sent no word timings this turn. */
  heard(buffered: number): string | null {
    return this.words.length ? spokenText(this.words, this.audioEnd, buffered) : null;
  }
}
