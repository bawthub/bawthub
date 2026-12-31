// TASK-4248: hands what flows through it to the page as int16 mono at 24 kHz, for
// the iPhone app to play (nativeSpeech.ts). It sends as long as there is sound,
// then a second of silence, so a pause inside a reply keeps its length.
const RATE = 24000;
const BATCH = 1920; // 80 ms, as the call's mic frames
const TRAILING_BATCHES = 12;

class SpeechTapProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // The context runs at a multiple of RATE, and speech has nothing above RATE / 2.
    this.step = Math.max(1, Math.round(sampleRate / RATE));
    this.skip = 0;
    this.epoch = 0;
    this.restart();
    this.port.onmessage = (event) => {
      this.epoch = event.data.epoch;
      this.restart();
    };
  }

  restart() {
    this.pcm = new Int16Array(BATCH);
    this.filled = 0;
    this.sound = false;
    this.quiet = TRAILING_BATCHES;
  }

  process(inputs) {
    const input = inputs[0][0];
    const length = input ? input.length : 128;
    let i = this.skip;
    for (; i < length; i += this.step) {
      const sample = input ? Math.max(-1, Math.min(1, input[i])) : 0;
      const value = Math.round(sample * 32767);
      if (value !== 0) this.sound = true;
      this.pcm[this.filled++] = value;
      if (this.filled === BATCH) this.send();
    }
    this.skip = i - length;
    return true;
  }

  send() {
    const { pcm, sound, epoch } = this;
    this.quiet = sound ? 0 : this.quiet + 1;
    this.filled = 0;
    this.sound = false;
    if (this.quiet > TRAILING_BATCHES) return;
    this.pcm = new Int16Array(BATCH);
    this.port.postMessage({ pcm, sound, epoch, at: currentTime }, [pcm.buffer]);
  }
}

registerProcessor("speech-tap-processor", SpeechTapProcessor);
