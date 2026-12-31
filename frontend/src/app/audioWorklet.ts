import { BUILD_ID } from "@/lib/buildId";

/** Plays one of `public/*-processor.js`: on the audio thread, or on the page where there isn't one. */
export type ProcessorNode = AudioNode & { port: MessagePort };

/**
 * `public/<name>.js`, at a URL of this build's own. Browsers keep that file for
 * an hour, so under a fixed URL a new page could run the last release's player,
 * which throws on a message it doesn't know and then stays silent (TASK-4083).
 */
const processorUrl = (name: string) => `/${name}.js?v=${encodeURIComponent(BUILD_ID)}`;

export const addAudioWorklet = (audioContext: AudioContext, name: string) =>
  audioContext.audioWorklet.addModule(processorUrl(name));

export const getAudioWorkletNode = async (
  audioContext: AudioContext,
  name: string,
  options: AudioWorkletNodeOptions = {},
): Promise<ProcessorNode> => {
  if (!audioContext.audioWorklet) return pageProcessorNode(audioContext, name, options);
  try {
    return new AudioWorkletNode(audioContext, name, options);
  } catch {
    await addAudioWorklet(audioContext, name);
    return new AudioWorkletNode(audioContext, name, options);
  }
};

/** What the audio thread asks a processor for at a time. */
const QUANTUM = 128;
/** 85 ms at 48 kHz: how long the page can be busy before the sound breaks up. */
const PAGE_BUFFER = 4096;

interface Processor {
  process: (inputs: Float32Array[][], outputs: Float32Array[][]) => boolean;
}
type ProcessorClass = new (options: AudioWorkletNodeOptions) => Processor;
type ProcessorFile = {
  default: (base: object, register: (name: string, processor: ProcessorClass) => void, sampleRate: number, currentFrame: number) => void;
};

/**
 * TASK-4972: browsers have no audio thread for pages at a plain http:// network
 * address, and every spoken reply was silent there. The same file runs on the
 * page instead. For processors that only play: it is given no input.
 */
async function pageProcessorNode(audioContext: AudioContext, name: string, options: AudioWorkletNodeOptions): Promise<ProcessorNode> {
  const response = await fetch(processorUrl(name));
  if (!response.ok) throw new Error(`${name}.js: ${response.status}`);
  // The names the audio thread would give the file, as arguments. An import, not eval, which the page's policy refuses.
  const wrapped = `export default (AudioWorkletProcessor, registerProcessor, sampleRate, currentFrame) => {${await response.text()}\n};`;
  const url = URL.createObjectURL(new Blob([wrapped], { type: "text/javascript" }));
  let file: ProcessorFile;
  try {
    file = await import(/* @vite-ignore */ url) as ProcessorFile;
  } finally {
    URL.revokeObjectURL(url);
  }

  const { port1, port2 } = new MessageChannel();
  const registered = new Map<string, ProcessorClass>();
  file.default(class { port = port2; }, (key, processor) => registered.set(key, processor), audioContext.sampleRate, 0);
  const Registered = registered.get(name);
  if (!Registered) throw new Error(`${name}.js registered no ${name}`);
  const processor = new Registered(options);

  const node = audioContext.createScriptProcessor(PAGE_BUFFER, 1, 1);
  node.onaudioprocess = ({ outputBuffer }) => {
    const output = outputBuffer.getChannelData(0);
    output.fill(0);
    for (let i = 0; i < output.length; i += QUANTUM) processor.process([], [[output.subarray(i, i + QUANTUM)]]);
  };
  return Object.assign(node, { port: port1 });
}
