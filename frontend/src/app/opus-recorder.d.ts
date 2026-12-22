declare module "opus-recorder" {
  interface RecorderOptions {
    /** Record this node instead of opening getUserMedia (its context is used). */
    sourceNode?: AudioNode;
    encoderPath: string;
    bufferLength: number;
    encoderFrameSize: number;
    encoderSampleRate: number;
    maxFramesPerPage: number;
    numberOfChannels: number;
    recordingGain: number;
    resampleQuality: number;
    encoderComplexity: number;
    encoderApplication: number;
    streamPages: boolean;
  }

  export default class Recorder {
    constructor(options: RecorderOptions);
    start(): Promise<void>;
    stop(): Promise<void>;
    close(): Promise<void>;
    ondataavailable: (data: Uint8Array) => void;
    encodedSamplePosition: number;
    // The live mic MediaStream opus-recorder acquires on start(). Exposed so
    // callers can explicitly stop its tracks on teardown — stop() alone does
    // not reliably release the mic on iOS.
    stream?: MediaStream;
    audioContext: AudioContext;
    sourceNode?: AudioNode;
    /** Opens the mic during start(); sets stream and sourceNode. */
    initSourceNode(): Promise<void>;
  }
}


type DecoderWorker = Worker