/**
 * The reply being read aloud is its own player (TASK-4196): its current
 * sentence is marked, a tap on a sentence reads from there, and Left / Right on
 * its button go by sentence. Drawn on the reply that is on screen, outside
 * React: nothing in the text moves or renders again.
 */
import { memo, useEffect, useRef, type RefObject } from "react";
import { create } from "zustand";
import { useManualSpeakContext, type ManualSpeak } from "../useManualSpeak";
import { clearWord, lightWord } from "../voice/callSpokenWord";
import { engagedReply, replyPhase } from "./responseAudioInfo";
import { readFrom, replyAudio, useResponseAudio } from "./responseAudioStore";
import { placeOf, readSentences, readWords, textFrom, wordAt, wordRange, type TextSentence, type TextWord } from "./replyText";
import { quietWatch, LEAD_SEC, RESTART_AFTER, sentenceAt, sentenceTimes, spokenStarts, stepSentence, type SentenceTimes } from "./sentenceTimes";

interface Progress {
  id: string | null;
  /** How much of the reply has been heard, 0 to 1. */
  share: number;
  /** Whole seconds to go; null while the reply's length isn't known. */
  leftSec: number | null;
}
/** For the reply's button and time left; changes only when they do. */
export const useReplyProgress = create<Progress>(() => ({ id: null, share: 0, leftSec: null }));

function setProgress(id: string, share: number, leftSec: number | null): void {
  const rounded = Math.round(Math.min(1, Math.max(0, share)) * 200) / 200;
  const p = useReplyProgress.getState();
  if (p.id !== id || p.share !== rounded || p.leftSec !== leftSec) useReplyProgress.setState({ id, share: rounded, leftSec });
}

/** Marks and taps for the replies in one chat's scroll area. Memoized: the list
 *  around it renders again on every new line of a streaming reply. */
export const ReplyReader = memo(function ReplyReader({ scope, bot }: { scope: RefObject<HTMLElement | null>; bot: string }): null {
  const id = useResponseAudio(engagedReply);
  const speaker = useManualSpeakContext();
  const latest = useRef(speaker);
  useEffect(() => { latest.current = speaker; }, [speaker]);
  useEffect(() => {
    if (id && scope.current) return followReply(scope.current, id, bot, () => latest.current);
  }, [scope, id, bot]);
  return null;
});

const NOT_A_SENTENCE = "a,button,input,textarea,select,summary,label,pre,img,video,audio,iframe,[role=button],[contenteditable=true]";
/** Without any word or sentence to go by, a key press moves this far. */
const BLIND_STEP_SEC = 5;
/** Moved further than this, a press was a drag or a scroll. */
const TAP_SLOP = 8;

function followReply(scope: HTMLElement, id: string, bot: string, speaker: () => ManualSpeak): () => void {
  let root: Element | null = null;
  let words: TextWord[] = [];
  let texts: string[] = [];
  let sentences: TextSentence[] = [];
  /** Sentences before the first one this read has: they take a new read. */
  let earlier = 0;
  let times: SentenceTimes = { starts: [], words: [] };
  let timedFor = "";
  let textStale = true;
  let drawn = "";
  let hovered = -1;
  let pointer: { x: number; y: number } | null = null;
  let frame = 0;
  const isQuiet = quietWatch();
  const sized = new ResizeObserver(() => { drawn = ""; wake(); });

  /** The reply on screen and its text, read again only after it changed. */
  function look(): void {
    const button = scope.querySelector(`[data-read-aloud="${CSS.escape(id)}"]`);
    const found = button?.closest("[data-assistant-turn]") ?? null;
    if (found !== root) {
      if (root) sized.unobserve(root);
      wipe();
      root = found;
      if (root) sized.observe(root);
      textStale = true;
    }
    if (!textStale) return;
    textStale = false;
    words = root ? readWords(root) : [];
    texts = words.map((w) => w.text);
    sentences = readSentences(words);
    timedFor = drawn = "";
  }

  function draw(): void {
    cancelAnimationFrame(frame);
    frame = 0;
    if (textStale || !root?.isConnected) look();
    const audio = replyAudio(id);
    if (!audio) return;
    const { position, duration } = audio;
    const key = `${audio.words.length}:${duration ?? ""}`;
    if (key !== timedFor) {
      timedFor = key;
      const first = wordAt(words, audio.from);
      earlier = first ? Math.max(0, sentences.findIndex((s) => s.from >= first)) : 0;
      const read = sentenceTimes(texts.slice(first), sentences.slice(earlier).map((s) => ({ from: s.from - first, to: s.to - first })), audio.words, duration);
      times = {
        starts: [...sentences.slice(0, earlier).map(() => null), ...read.starts],
        words: read.words.map((w) => ({ at: w.at, word: w.word + first })),
      };
    }
    const playing = replyPhase(useResponseAudio.getState(), id) === "playing";
    const spoken = times.words.findLast((w) => w.at <= position);
    const reached = sentenceAt(times.starts, position);
    const begun = Math.max(spoken?.at ?? 0, times.starts[reached] ?? 0);
    const now = isQuiet(audio, begun, playing, performance.now()) ? -1 : reached;
    const sentence = sentences[now];
    const lit = spoken && sentence && spoken.word >= sentence.from && spoken.word < sentence.to ? spoken.word : -1;
    const first = sentences[earlier]?.from ?? 0;
    const share = duration ? (position - audio.began) / Math.max(0.1, duration - audio.began)
      : texts.length && spoken ? (spoken.word + 1 - first) / (texts.length - first) : 0;
    setProgress(id, share, duration ? Math.max(0, Math.ceil(duration - position)) : null);
    if (hovered >= 0 && !tappable(hovered)) hovered = -1;
    const next = `${now}:${hovered}:${lit}`;
    if (next !== drawn) {
      drawn = next;
      mark(now, hovered);
      if (lit >= 0) lightWord(followReply, words[lit]!);
      else clearWord(followReply);
    }
    if (playing) wake();
  }

  function wake(): void {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function mark(now: number, hover: number): void {
    for (const layer of layers()) {
      const at = layer.getBoundingClientRect();
      const boxes: HTMLElement[] = [];
      for (const [i, look] of [[now, "now"], [hover === now ? -1 : hover, "hover"]] as const) {
        const s = sentences[i];
        const first = s && words[s.from]!;
        if (!first || !layer.parentElement!.contains(first.block.nodes[0]!.node)) continue;
        for (const line of lines(wordRange(first, words[s.to - 1]!))) {
          const box = document.createElement("div");
          box.dataset.readLine = look;
          box.style.cssText = `left:${line.left - at.left - 4}px;top:${line.top - at.top - 2}px;width:${line.right - line.left + 8}px;height:${line.bottom - line.top + 4}px`;
          boxes.push(box);
        }
      }
      layer.replaceChildren(...boxes);
    }
  }

  function layers(): NodeListOf<Element> | [] {
    return root?.querySelectorAll("[data-read-mark]") ?? [];
  }

  function wipe(): void {
    for (const layer of layers()) layer.replaceChildren();
    clearWord(followReply);
    scope.style.removeProperty("cursor");
    drawn = "";
  }

  /** Read anew from a sentence this read left out (TASK-4750). */
  function speakFrom(i: number): void {
    const { from } = sentences[i]!;
    const { speak, stop, speakingId, loadingId } = speaker();
    if (speakingId || loadingId) stop();
    speak(id, textFrom(words, from), { ...placeOf(words, from), picked: true });
  }

  /** Whether sentence `i` can be read from: it is spoken and its sound is here,
   *  or it comes before what this read has. */
  function tappable(i: number): boolean {
    if (i < earlier) return speaker().available;
    const at = times.starts[i];
    return at != null && at < (replyAudio(id)?.arrived ?? 0);
  }

  function sentenceUnder(x: number, y: number, target: EventTarget | null): number {
    if (!(target instanceof Element) || !root?.contains(target) || target.closest(NOT_A_SENTENCE)) return -1;
    const caret = caretAt(x, y);
    const near = caret && words.findIndex(({ block, end }) => block.nodes.some((n) => n.node === caret.node && n.at + caret.offset <= end));
    const i = near == null || near < 0 ? -1 : sentences.findIndex((s) => near < s.to);
    if (i < 0 || !tappable(i)) return -1;
    // The caret snaps to the nearest text; the pointer has to be on it.
    const s = sentences[i]!;
    return lines(wordRange(words[s.from]!, words[s.to - 1]!))
      .some((r) => x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 3 && y <= r.bottom + 3) ? i : -1;
  }

  const selecting = () => document.getSelection()?.isCollapsed === false;
  let press: { x: number; y: number; selecting: boolean } | null = null;
  const onDown = (e: PointerEvent) => { press = { x: e.clientX, y: e.clientY, selecting: selecting() }; };
  const onClick = (e: MouseEvent) => {
    const from = press;
    press = null;
    if (e.defaultPrevented || e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!from || from.selecting || selecting() || Math.hypot(e.clientX - from.x, e.clientY - from.y) > TAP_SLOP) return;
    draw();
    const i = sentenceUnder(e.clientX, e.clientY, e.target);
    if (i < 0) return;
    if (i < earlier) return speakFrom(i);
    readFrom(id, Math.max(0, times.starts[i]! - LEAD_SEC), bot);
    wake();
  };
  const onMove = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    if (pointer?.x === e.clientX && pointer.y === e.clientY) return;
    pointer = { x: e.clientX, y: e.clientY };
    const over = e.buttons ? -1 : sentenceUnder(e.clientX, e.clientY, e.target);
    if (over === hovered) return;
    hovered = over;
    if (over >= 0) scope.style.cursor = "pointer";
    else scope.style.removeProperty("cursor");
    wake();
  };
  const onLeave = () => { hovered = -1; scope.style.removeProperty("cursor"); wake(); };
  const onKey = (e: KeyboardEvent) => {
    const by = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!by || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    if ((e.target as Element).closest("[data-read-aloud]")?.getAttribute("data-read-aloud") !== id) return;
    e.preventDefault();
    e.stopPropagation();
    const audio = replyAudio(id);
    if (!audio) return;
    draw();
    const begin = times.starts[earlier] ?? 0;
    if (by < 0 && earlier && speaker().available && audio.position - begin <= RESTART_AFTER) return speakFrom(earlier - 1);
    const known = times.starts.some((at) => at !== null) ? times.starts : spokenStarts(audio.words);
    const to = known.length ? stepSentence(known, audio.position, by) : Math.max(0, audio.position + by * BLIND_STEP_SEC);
    if (to === null || to >= audio.arrived) return;
    readFrom(id, Math.max(0, to - LEAD_SEC), bot);
    wake();
  };

  // Its text changed (our own marks don't count), or its row came or went.
  const changed = new MutationObserver((records) => {
    if (root?.isConnected && !records.some((r) => root!.contains(r.target)
      && !(r.target instanceof Element && r.target.hasAttribute("data-read-mark")))) return;
    textStale = true;
    wake();
  });
  changed.observe(scope, { subtree: true, childList: true, characterData: true });
  const stopWatching = useResponseAudio.subscribe(wake);
  scope.addEventListener("pointerdown", onDown);
  scope.addEventListener("click", onClick);
  scope.addEventListener("pointermove", onMove);
  scope.addEventListener("pointerleave", onLeave);
  scope.addEventListener("keydown", onKey);
  wake();

  return () => {
    cancelAnimationFrame(frame);
    changed.disconnect();
    sized.disconnect();
    stopWatching();
    scope.removeEventListener("pointerdown", onDown);
    scope.removeEventListener("click", onClick);
    scope.removeEventListener("pointermove", onMove);
    scope.removeEventListener("pointerleave", onLeave);
    scope.removeEventListener("keydown", onKey);
    wipe();
    if (useReplyProgress.getState().id === id) useReplyProgress.setState({ id: null, share: 0, leftSec: null });
  };
}

function caretAt(x: number, y: number): { node: Node; offset: number } | null {
  if (document.caretPositionFromPoint) {
    const at = document.caretPositionFromPoint(x, y);
    return at && { node: at.offsetNode, offset: at.offset };
  }
  const at = document.caretRangeFromPoint?.(x, y);
  return at ? { node: at.startContainer, offset: at.startOffset } : null;
}

interface Line { left: number; right: number; top: number; bottom: number }

/** A range's boxes, one per line of text. */
function lines(range: Range): Line[] {
  const out: Line[] = [];
  for (const r of range.getClientRects()) {
    if (!r.width) continue;
    const middle = (r.top + r.bottom) / 2;
    const line = out.find((l) => middle > l.top && middle < l.bottom);
    if (!line) {
      out.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
      continue;
    }
    line.left = Math.min(line.left, r.left);
    line.right = Math.max(line.right, r.right);
    line.top = Math.min(line.top, r.top);
    line.bottom = Math.max(line.bottom, r.bottom);
  }
  return out;
}
