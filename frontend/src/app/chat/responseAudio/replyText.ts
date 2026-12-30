/**
 * A reply's text as it stands on screen, for following its speech
 * (TASK-2948, TASK-4196): the words and sentences of its rendered markdown.
 * Code blocks and controls are left out; they are never spoken.
 */

import type { SpokenFrom } from "./capturedWav";

export interface TextWord {
  text: string;
  block: TextBlock;
  /** Within the block's text. */
  start: number;
  end: number;
}

/** One paragraph, list item, heading or table cell. */
export interface TextBlock {
  text: string;
  /** Which of the reply's bubbles it is in. */
  bubble: number;
  nodes: { node: Text; at: number }[];
}

export interface TextSentence {
  /** Range of the reply's words, `to` excluded. */
  from: number;
  to: number;
}

const BLOCKS = "p,li,h1,h2,h3,h4,h5,h6,td,th,dt,dd,blockquote,div";
const NOT_READ = "pre,button,svg,style,script,select,textarea,[aria-hidden=true],.katex-mathml";

/** Words of every reply bubble under `root` (which may itself be one). */
export function readWords(root: Element): TextWord[] {
  const words: TextWord[] = [];
  for (const block of readBlocks(root)) {
    for (const m of block.text.matchAll(/\S+/g)) words.push({ text: m[0], block, start: m.index, end: m.index + m[0].length });
  }
  return words;
}

function readBlocks(root: Element): TextBlock[] {
  const blocks: TextBlock[] = [];
  const bubbles = [...root.querySelectorAll("[data-assistant-bubble]")];
  let holder: Element | null = null;
  let block: TextBlock | null = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, (n) => {
    if (n instanceof Element) {
      if (n.matches(NOT_READ)) return NodeFilter.FILTER_REJECT;
      return n.localName === "br" ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    }
    return n.parentElement?.closest("[data-assistant-bubble] .markdown-body") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!(n instanceof Text)) {
      if (block) block.text += "\n";
      continue;
    }
    const at: Element | null = n.parentElement!.closest(BLOCKS);
    if (!block || at !== holder) {
      holder = at;
      block = { text: "", bubble: Math.max(0, bubbles.indexOf(n.parentElement!.closest("[data-assistant-bubble]")!)), nodes: [] };
      blocks.push(block);
    }
    block.nodes.push({ node: n, at: block.text.length });
    block.text += n.data.replace(/\s/g, " "); // only a <br> is a line of its own
  }
  return blocks;
}

/** The words cut into sentences. A sentence never runs over a block's end. */
export function readSentences(words: readonly TextWord[]): TextSentence[] {
  const sentences: TextSentence[] = [];
  for (let from = 0; from < words.length;) {
    const { block } = words[from]!;
    for (const end of sentenceEnds(block.text)) {
      let to = from;
      while (to < words.length && words[to]!.block === block && words[to]!.start < end) to++;
      if (to > from) sentences.push({ from, to });
      from = to;
    }
  }
  return sentences;
}

/** Where word `at` is, in a form that holds while the reply grows. */
export function placeOf(words: readonly TextWord[], at: number): SpokenFrom {
  const { bubble } = words[at]!.block;
  return { bubble, word: at - words.findIndex((w) => w.block.bubble === bubble) };
}

/** The word a read starts at: 0 when it is from the top, or not on screen. */
export function wordAt(words: readonly TextWord[], from: SpokenFrom | undefined): number {
  const first = from ? words.findIndex((w) => w.block.bubble === from.bubble) : -1;
  return first < 0 ? 0 : Math.min(words.length - 1, first + from!.word);
}

/** The text from word `at` to the reply's end, a paragraph per block. */
export function textFrom(words: readonly TextWord[], at: number): string {
  return words.slice(at).map((w, i, all) => (i === 0 ? "" : w.block === all[i - 1]!.block ? " " : "\n\n") + w.text).join("");
}

function sentenceEnds(text: string): number[] {
  const Segmenter = typeof Intl !== "undefined" ? Intl.Segmenter : undefined;
  const ends = Segmenter
    ? [...new Segmenter(undefined, { granularity: "sentence" }).segment(text)].map((s) => s.index + s.segment.length)
    : [...text.matchAll(/[.!?…]+["'”’)\]]*\s+/g)].map((m) => m.index + m[0].length);
  if (ends.at(-1) !== text.length) ends.push(text.length);
  return ends;
}

/** The document range from one word to another of the same block. */
export function wordRange(first: TextWord, last: TextWord = first): Range {
  const range = document.createRange();
  range.setStart(...place(first.block, first.start, false));
  range.setEnd(...place(last.block, last.end, true));
  return range;
}

function place({ nodes }: TextBlock, offset: number, end: boolean): [Text, number] {
  const n = nodes.findLast((p) => (end ? p.at < offset : p.at <= offset && p.at + p.node.length > offset)) ?? nodes[0]!;
  return [n.node, Math.min(n.node.length, offset - n.at)];
}
