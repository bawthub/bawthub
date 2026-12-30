// TODO: is there a way to get type-checking on this?

function asMs(samples) {
  return ((samples * 1000) / sampleRate).toFixed(1);
}

function asSamples(mili) {
  return Math.round((mili * sampleRate) / 1000);
}

const DEFAULT_MAX_BUFFER_MS = 30 * 1000;

const debug = (...args) => {
  // console.debug(...args);
};

class AudioOutputProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    debug("AudioOutputProcessor created", currentFrame, sampleRate);

    // Max buffered audio before the low-latency drop-and-catch-up kicks in.
    // Live voice calls keep the 30s default — their audio must not lag the
    // realtime conversation. Chat TTS playback passes a large value via
    // processorOptions.maxBufferMs so a long reply (synthesized ~3.7x faster
    // than realtime) is fully buffered and plays out at 1x, instead of
    // overflowing this ceiling, collapsing the buffer to 80ms, and
    // fast-forwarding/skipping the remainder (TASK-447 follow-up).
    this.configuredMaxBufferMs =
      (options &&
        options.processorOptions &&
        options.processorOptions.maxBufferMs) ||
      DEFAULT_MAX_BUFFER_MS;

    // Buffer length definitions
    const frameSize = asSamples(80);
    // initialBufferSamples: we wait to have at least that many samples before starting to play
    // Chat TTS passes a longer start buffer (TASK-2949): a reply's first
    // chunk can be one word, and starting after 240 ms underran mid-word.
    // Live calls pass 400 ms: 240 ms still chopped call replies' first word.
    const initialBufferMs =
      options && options.processorOptions && options.processorOptions.initialBufferMs;
    this.initialBufferSamples = initialBufferMs
      ? asSamples(initialBufferMs)
      : 3 * frameSize;
    // TASK-4083: speech that starts after a quiet (a reply, or a reply going on
    // after the bot worked) can come as one scrap or word, then nothing for up
    // to a second. Played alone it is a blip, then silence. So a call lets an
    // opening shorter than openingSamples wait this long for what follows it.
    this.firstWaitSamples = asSamples(
      (options && options.processorOptions && options.processorOptions.firstWaitMs) || 0
    );
    this.openingSamples = Math.max(asSamples(800), this.initialBufferSamples);
    // once we have enough samples, we further wait that long before starting to play.
    // This allows to have buffer lengths that are not a multiple of frameSize.
    this.partialBufferSamples = asSamples(40);
    // If the buffer length goes over that many, we will drop the oldest packets until
    // we reach back initialBufferSamples + partialBufferSamples.
    this.maxBufferSamples = asSamples(this.configuredMaxBufferMs);
    // increments
    this.partialBufferIncrement = asSamples(5);
    this.maxPartialWithIncrements = asSamples(80);

    // TASK-3870: calls light each word as it plays, so they ask how much of
    // everything received has left the queue. Counted across resets.
    this.reportPlayed = !!(
      options && options.processorOptions && options.processorOptions.reportPlayed
    );
    this.receivedSamples = 0;
    this.reportedSamples = 0;

    // State and metrics
    this.initState();

    this.port.onmessage = (event) => {
      if (event.data.type == "reset") {
        debug("Reset audio processor state.");
        this.initState();
        return;
      }
      if (event.data.type == "complete") {
        // The reply is all here: nothing more to wait for.
        if (this.frames.length > 0) this.complete = true;
        if (!this.started && this.currentSamples() >= this.initialBufferSamples) this.start();
        return;
      }
      let frame = event.data.frame;
      this.frames.push(frame);
      this.receivedSamples += frame.length;
      const enough = this.opening() ? this.openingSamples : this.initialBufferSamples;
      if (this.currentSamples() >= enough && !this.started) {
        this.start();
      }
      if (this.pidx < 20) {
        debug(
          this.timestamp(),
          "Got packet",
          this.pidx++,
          asMs(this.currentSamples()),
          asMs(frame.length)
        );
      }
      if (this.currentSamples() >= this.totalMaxBufferSamples()) {
        debug(
          this.timestamp(),
          "Dropping packets",
          asMs(this.currentSamples()),
          asMs(this.totalMaxBufferSamples())
        );
        const target = this.initialBufferSamples + this.partialBufferSamples;
        while (
          this.currentSamples() >
          this.initialBufferSamples + this.partialBufferSamples
        ) {
          const first = this.frames[0];
          let to_remove = this.currentSamples() - target;
          to_remove = Math.min(
            first.length - this.offsetInFirstBuffer,
            to_remove
          );
          this.offsetInFirstBuffer += to_remove;
          this.timeInStream += to_remove / sampleRate;
          if (this.offsetInFirstBuffer == first.length) {
            this.frames.shift();
            this.offsetInFirstBuffer = 0;
          }
        }
        debug(this.timestamp(), "Packet dropped", asMs(this.currentSamples()));
      }
      this.port.postMessage({
        totalAudioPlayed: this.totalAudioPlayed,
        actualAudioPlayed: this.actualAudioPlayed,
        delay: event.data.micDuration - this.timeInStream,
        minDelay: this.minDelay,
        maxDelay: this.maxDelay,
        bufferedSamples: this.currentSamples(),
        underruns: this.underruns || 0,
      });
    };
  }

  initState() {
    this.frames = [];
    this.offsetInFirstBuffer = 0;
    this.firstOut = false;
    this.remainingPartialBufferSamples = 0;
    this.timeInStream = 0;
    this.resetStart();

    // Metrics
    this.totalAudioPlayed = 0;
    this.actualAudioPlayed = 0;
    this.maxDelay = 0;
    this.minDelay = 2000;
    // Debug
    this.pidx = 0;
    // Samples since the audio ran out while the voice was sounding; -1 when it didn't.
    this.drySamples = -1;
    // Samples with nothing queued since audio last played.
    this.idleSamples = Infinity;

    // For now let's reset the buffer params.
    this.partialBufferSamples = asSamples(40);
  }

  totalMaxBufferSamples() {
    return (
      this.maxBufferSamples +
      this.partialBufferSamples +
      this.initialBufferSamples
    );
  }

  timestamp() {
    return Date.now() % 1000;
  }

  currentSamples() {
    let samples = 0;
    for (let k = 0; k < this.frames.length; k++) {
      samples += this.frames[k].length;
    }
    samples -= this.offsetInFirstBuffer;
    return samples;
  }

  resetStart() {
    this.started = false;
    this.bufferWaitSamples = 0;
    this.complete = false;
  }

  /** What is queued starts speech after a quiet, and more of it is to come. */
  opening() {
    return this.firstWaitSamples > 0 && !this.complete && this.idleSamples >= sampleRate;
  }

  start() {
    this.started = true;
    this.remainingPartialBufferSamples = this.partialBufferSamples;
    this.firstOut = true;
  }

  canPlay() {
    return (
      this.started &&
      this.frames.length > 0 &&
      this.remainingPartialBufferSamples <= 0
    );
  }

  // TASK-3492: report the moment queued audio runs out, so the page knows a
  // reply has actually finished playing (enqueue reports alone can't say).
  process(inputs, outputs) {
    const hadFrames = this.frames.length > 0;
    const keep = this.processFrames(inputs, outputs);
    if (hadFrames && this.frames.length === 0) this.port.postMessage({ drained: true });
    if (this.reportPlayed) this.postPlayed();
    return keep;
  }

  postPlayed() {
    const played = this.receivedSamples - this.currentSamples();
    const since = played - this.reportedSamples;
    if (since <= 0 || (since < asSamples(40) && this.frames.length > 0)) return;
    this.reportedSamples = played;
    this.port.postMessage({ playedSamples: played });
  }

  processFrames(inputs, outputs) {
    const delay = this.currentSamples() / sampleRate;
    if (this.canPlay()) {
      this.maxDelay = Math.max(this.maxDelay, delay);
      this.minDelay = Math.min(this.minDelay, delay);
    }
    const output = outputs[0][0];
    if (this.drySamples >= 0 && !this.canPlay()) this.drySamples += output.length;
    // A short reply/tail may never reach the normal 240ms prebuffer. Give it
    // the same bounded wait, counted only while audio is queued (not while
    // idle), then drain it rather than stranding it until the next reply.
    if (this.frames.length === 0) this.idleSamples += output.length;
    else if (!this.started) {
      this.bufferWaitSamples += output.length;
      const wait = this.opening() ? Math.max(this.firstWaitSamples, this.initialBufferSamples) : this.initialBufferSamples;
      if (this.bufferWaitSamples >= wait) this.start();
    }
    if (!this.canPlay()) {
      if (this.actualAudioPlayed > 0) {
        this.totalAudioPlayed += output.length / sampleRate;
      }
      this.remainingPartialBufferSamples -= output.length;
      return true;
    }
    if (this.firstOut) {
      debug(
        this.timestamp(),
        "Audio resumed",
        asMs(this.currentSamples()),
        this.remainingPartialBufferSamples
      );
    }
    // TASK-4083: a reply that broke off and went on. A longer one is the next reply.
    if (this.drySamples >= 0) {
      if (this.drySamples < 5 * sampleRate) this.port.postMessage({ gapMs: Math.round((this.drySamples * 1000) / sampleRate) });
      this.drySamples = -1;
    }
    this.idleSamples = 0;
    let out_idx = 0;
    let anyAudio = false;
    while (out_idx < output.length && this.frames.length) {
      const first = this.frames[0];
      const to_copy = Math.min(
        first.length - this.offsetInFirstBuffer,
        output.length - out_idx
      );
      const subArray = first.subarray(
        this.offsetInFirstBuffer,
        this.offsetInFirstBuffer + to_copy
      );
      output.set(subArray, out_idx);
      let hasSignal = false;
      for (let i = 0; i < subArray.length; i++) {
        const sample = subArray[i];
        if (sample > 1e-4 || sample < -1e-4) {
          hasSignal = true;
          break;
        }
      }
      anyAudio = anyAudio || hasSignal;
      this.offsetInFirstBuffer += to_copy;
      out_idx += to_copy;
      if (this.offsetInFirstBuffer == first.length) {
        this.offsetInFirstBuffer = 0;
        this.frames.shift();
      }
    }
    if (this.firstOut) {
      this.firstOut = false;
      for (let i = 0; i < out_idx; i++) {
        output[i] *= i / out_idx;
      }
    }
    if (this.frames.length === 0) {
      // Exhaustion can land exactly on a render-quantum boundary. Always
      // re-arm the prebuffer: otherwise the next reply's first packet plays
      // immediately and clicks/stalls while the remaining packets arrive.
      // Only actual speech starvation increases the jitter allowance; silent
      // end-of-turn padding must not increase it (the old check was inverted).
      if (out_idx < output.length && anyAudio) {
        this.underruns = (this.underruns || 0) + 1;
        this.partialBufferSamples = Math.min(
          this.partialBufferSamples + this.partialBufferIncrement,
          this.maxPartialWithIncrements
        );
      }
      if (anyAudio) this.drySamples = 0;
      this.resetStart();
      // Ramp to exactly zero before the idle output, including exact-quantum
      // exhaustion. On resume, firstOut applies the matching fade-in.
      for (let i = 0; i < out_idx; i++) {
        output[i] *= (out_idx - 1 - i) / Math.max(1, out_idx - 1);
      }
    }
    this.totalAudioPlayed += output.length / sampleRate;
    this.actualAudioPlayed += out_idx / sampleRate;
    this.timeInStream += out_idx / sampleRate;

    return true;
  }
}
registerProcessor("audio-output-processor", AudioOutputProcessor);
