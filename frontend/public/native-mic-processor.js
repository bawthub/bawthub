// TASK-3383: plays the phone app's native mic frames (posted as Float32Array at
// the context's rate) into the audio graph, so the call's Opus recorder can
// encode them like a getUserMedia stream. Silence while no frame is queued.
class NativeMicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.offset = 0;
    this.port.onmessage = (event) => {
      if (event.data === "reset") {
        this.queue = [];
        this.offset = 0;
        return;
      }
      this.queue.push(event.data);
      // Keep at most ~1 s queued; a stalled page shouldn't replay old speech late.
      let queued = 0;
      for (const f of this.queue) queued += f.length;
      while (this.queue.length > 1 && queued > sampleRate) queued -= this.queue.shift().length;
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    if (!out) return true;
    let i = 0;
    while (i < out.length && this.queue.length) {
      const frame = this.queue[0];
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
