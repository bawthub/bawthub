// TASK-3383: plays the phone app's native mic frames (posted as Float32Array at
// the context's rate) into the audio graph, so the call's Opus recorder can
// encode them like a getUserMedia stream. Silence while no frame is queued.
//
// Sound queues up while the page's audio is stopped or still being built. Played
// as is, the whole call would stay that far behind (TASK-4536), so once more than
// BEHIND_S is queued its quiet frames are skipped: the words are kept, the pauses not.
const BEHIND_S = 0.25;
/** Peak below this is a pause; talking is at least twice as loud (BARGE_IN_MIN_LEVEL). */
const QUIET = 0.01;

class NativeMicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.offset = 0;
    this.port.onmessage = ({ data: samples }) => {
      this.queue.push({ samples, quiet: samples.every((s) => Math.abs(s) < QUIET) });
      let queued = -this.offset;
      for (const f of this.queue) queued += f.samples.length;
      const drop = (i) => {
        queued -= this.queue[i].samples.length - (i ? 0 : this.offset);
        if (!i) this.offset = 0;
        this.queue.splice(i, 1);
      };
      // A quiet frame right before a loud one stays: it can hold the word's first sound.
      for (let i = 0; i < this.queue.length - 1 && queued > BEHIND_S * sampleRate;) {
        if (this.queue[i].quiet && this.queue[i + 1].quiet) drop(i);
        else i++;
      }
      // Keep at most ~1 s queued; a stalled page shouldn't replay old speech late.
      while (this.queue.length > 1 && queued > sampleRate) drop(0);
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    if (!out) return true;
    let i = 0;
    while (i < out.length && this.queue.length) {
      const frame = this.queue[0].samples;
      const n = Math.min(out.length - i, frame.length - this.offset);
      out.set(frame.subarray(this.offset, this.offset + n), i);
      i += n;
      this.offset += n;
      if (this.offset >= frame.length) {
        this.queue.shift();
        this.offset = 0;
      }
    }
    if (i < out.length) out.fill(0, i);
    return true;
  }
}

registerProcessor("native-mic-processor", NativeMicProcessor);
