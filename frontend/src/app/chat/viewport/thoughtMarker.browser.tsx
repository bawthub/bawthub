// TASK-3962: in Auto a read thought folds to one 16px line, 18px between cards, once
// it is above the view (offscreenThoughts.browser.tsx covers tall ones), and the fold, the save and a reader's own open or close never move what is being read.
// Isolated fixture: the real reply and scroll lock; no bot turns or writes.
// await (await import('/src/app/chat/viewport/thoughtMarker.browser.tsx')).verifyThoughtMarker()
import React, { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PreferencesContext } from '@/lib/preferences';
import { AssistantTurn } from '../AssistantTurn';
import { REASONING_WINDOW_MODE_KEY } from '../reasoning/reasoningWindowMode';
import { ToolCardExpansionMemory } from '../ToolCardExpansionMemory';
import { StreamingHeightLock } from '../StreamingHeightLock';
import type { ToolActivityCall } from '../activity/agentActivity';
import type { MessageAuthor } from '../messageAuthor';
import { useChatScrollLock } from './useChatScrollLock';
import { NATURAL_CONTENT_STYLE } from './contentFloor';
import { createLayoutFrameSampler } from './layoutFrame.browser';

const author: MessageAuthor = {
  entityType: 'bot', entityId: 'fixture', status: 'canonical', displayName: 'Fixture', color: '#888',
  avatar: null, avatarRender: null, presentationResolved: true,
};
const thought = (name: string) => Array.from({ length: 6 }, (_, i) => `${name} line ${i + 1} of a synthetic reply.`).join('\n\n');
const first = thought('First'); const both = first + thought('Second');
const call = (index: number, reasoningOffset: number): ToolActivityCall => ({
  key: `c${index}`, toolUseId: `c${index}`, callId: `c${index}`, turnId: 'marker-turn', messageId: 'marker', createdAt: '2026-11-01T15:00:00Z',
  index, iteration: index + 1, name: 'Read', arguments: { file_path: `/fixture/${index}.ts` }, result: 'ok', status: 'completed',
  textOffset: 0, reasoningOffset,
});
// card, first thought, card, second thought, card
const calls = [call(0, 0), call(1, first.length), call(2, both.length)];
const answer = Array.from({ length: 30 }, (_, i) => `Answer line ${i + 1}.`).join('\n\n');

type View = { reasoning: string; calls: ToolActivityCall[]; text?: string; saved?: boolean; hidden?: boolean };
type Api = { container: HTMLDivElement; show: (view: View) => void };
function Fixture({ expose, lock, turn }: { expose: (api: Api) => void; lock: boolean; turn: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [view, show] = useState<View>({ reasoning: '', calls: [] });
  const controller = useChatScrollLock({ scrollContainerRef: ref, liveTurn: !view.saved });
  useLayoutEffect(() => { expose({ container: ref.current!, show }); controller.restoreLockedAnchor(); }, [expose, controller]);
  useLayoutEffect(() => {
    if (!lock) return;
    ref.current!.scrollTop = 300;
    controller.lock();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- set the reader's place once
  }, [lock]);
  return <div ref={ref} onScroll={controller.handleScroll} onWheelCapture={controller.noteUserScrollIntent}
    style={{ height: 700, overflowY: 'auto', overflowAnchor: 'none', position: 'relative' }}>
    <div><div data-chat-natural-content style={NATURAL_CONTENT_STYLE}>
      {Array.from({ length: 15 }, (_, i) => <div key={i} data-msg-id={`h${i}`} data-scroll-anchor={`h${i}`} style={{ height: 100 }}>History {i}</div>)}
      <div data-msg-id="live" data-msg-key="live"><StreamingHeightLock active={!view.saved}>
        {!view.hidden && <AssistantTurn key={view.saved ? 'saved' : 'live'} scrollKey={view.saved ? `saved:${turn}` : `live:${turn}`}
          scrollAlias={view.saved ? `live:${turn}` : undefined} content={view.text ?? ''} reasoning={view.reasoning} calls={view.calls}
          streaming={!view.saved} showTyping={false} botId="fixture" author={author} palette={null} />}
      </StreamingHeightLock></div>
    </div></div>
  </div>;
}

// Opened thoughts are remembered per reply, so each run is a new reply.
let turns = 0;
async function scenario(scrolledUp: boolean) {
  const turn = `marker-${Date.now()}-${turns++}`;
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${window.innerWidth}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  const render = (lock: boolean) => flushSync(() => root.render(<QueryClientProvider client={client}><ToolCardExpansionMemory>
    <Fixture turn={turn} lock={lock} expose={value => { api = value; }} /></ToolCardExpansionMemory></QueryClientProvider>));
  render(false);
  const sampler = createLayoutFrameSampler();
  const lines = () => [...host.querySelectorAll<HTMLElement>('[data-thought-row="marker"]')];
  const cards = () => [...host.querySelectorAll<HTMLElement>('.tool-card')];
  const open = () => lines().map(line => line.getAttribute('aria-expanded') === 'true');
  let locked = false;
  const reader = () => (locked ? host.querySelector<HTMLElement>('[data-msg-id="h5"]')! : cards()[2] ?? host).getBoundingClientRect().top;
  let last = 0; let jump = 0;
  const frames = async (ms: number) => {
    const end = performance.now() + ms;
    do {
      await sampler.next();
      const at = reader();
      jump = Math.max(jump, Math.abs(at - last)); last = at;
    } while (performance.now() < end);
  };
  // Thoughts read the wall clock, so the reading time has to pass for real.
  const folded = async (count: number) => { for (let i = 0; i < 80 && lines().length < count; i++) await frames(250); };
  try {
    flushSync(() => api.show({ reasoning: first, calls: calls.slice(0, 1) }));
        await frames(400);
    flushSync(() => api.show({ reasoning: both, calls: calls.slice(0, 2) }));
    await frames(400);
    flushSync(() => api.show({ reasoning: both, calls }));
    await frames(400);
    const early = lines().length;
    // The answer pushes both thoughts above the view, where they may fold.
    flushSync(() => api.show({ reasoning: both, calls, text: answer }));
    await frames(1500);
    last = reader(); jump = 0;
    await folded(2);
    const foldJump = jump;
    await frames(3000);
    const box = (el: HTMLElement) => el.getBoundingClientRect();
    if (scrolledUp) { render(true); locked = true; await frames(300); }
    const gaps = lines().map((_, i) => box(cards()[i + 1]).top - box(cards()[i]).bottom);
    const lineHeights = lines().map(line => box(line).height);
    const shut = open();
    lines()[1]?.click(); await frames(300);
    const reopened = open();
    last = reader(); jump = 0;
    flushSync(() => api.show({ reasoning: both, calls, text: answer, saved: true }));
    await frames(500);
    const saveJump = jump; const saved = open();
    flushSync(() => api.show({ reasoning: both, calls, text: answer, saved: true, hidden: true }));
    flushSync(() => api.show({ reasoning: both, calls, text: answer, saved: true }));
    await sampler.next();
    const returned = open();
    const checks = {
      readingTimeKept: early === 0,
      foldsToLines: shut.join() === 'false,false',
      lineIs16px: lineHeights.every(height => Math.abs(height - 16) < 0.5),
      gapIs18px: gaps.length === 2 && gaps.every(gap => Math.abs(gap - 18) < 0.75),
      opensAlone: reopened.join() === 'false,true',
      openAfterSave: saved.join() === 'false,true',
      openAfterRemount: returned.join() === 'false,true',
      foldHoldsPlace: foldJump <= 1,
      saveHoldsPlace: !scrolledUp || saveJump <= 1,
    };
    return { name: 'auto', scrolledUp, ok: Object.values(checks).every(Boolean), checks, gaps, lineHeights, foldJump, saveJump };
  } finally { sampler.dispose(); flushSync(() => root.unmount()); client.clear(); host.remove(); }
}

/** TASK-4956: on Min a thought the reader opened folds back to its card when
 *  closed, still there to reopen. At the latest the chat follows, so what is
 *  below the thought holds still; scrolled up, the thought itself does. */
async function minScenario(scrolledUp: boolean) {
  const turn = `min-${Date.now()}-${turns++}`;
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${window.innerWidth}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  const prefs = {
    get: <T,>(key: string, fallback: T) => (key === REASONING_WINDOW_MODE_KEY ? 'min' as T : fallback),
    set() {}, remove() {}, setEntry() {}, initialize: async () => null, owner: null, loadError: false, loading: false,
  };
  const render = (lock: boolean) => flushSync(() => root.render(<QueryClientProvider client={client}><PreferencesContext.Provider value={prefs}><ToolCardExpansionMemory>
    <Fixture turn={turn} lock={lock} expose={value => { api = value; }} /></ToolCardExpansionMemory></PreferencesContext.Provider></QueryClientProvider>));
  render(false);
  const sampler = createLayoutFrameSampler();
  const rows = () => [...host.querySelectorAll<HTMLElement>('[data-thought-row]')];
  const states = () => rows().map(row => row.getAttribute('aria-expanded')).join();
  const shot = async (label: string) => { if (!scrolledUp) await (window as { __shot?: (label: string) => Promise<void> }).__shot?.(label); };
  const frames = async (ms: number) => { const end = performance.now() + ms; do await sampler.next(); while (performance.now() < end); };
  const still = () => (scrolledUp ? rows()[0] : host.querySelectorAll('.tool-card')[1])?.getBoundingClientRect().top ?? Infinity;
  /** Clicks the thought; how far what should hold still strays in the next
   *  600 ms, and how far off it ends. */
  const click = async () => {
    const at = still(); let moved = 0;
    rows()[0].click();
    const end = performance.now() + 600;
    do {
      await sampler.next();
      moved = Math.max(moved, Math.abs(still() - at));
    } while (performance.now() < end);
    return { moved, off: Math.abs(still() - at) };
  };
  try {
    const text = 'A short answer.';
    flushSync(() => api.show({ reasoning: first, calls: calls.slice(0, 1) })); await frames(400);
    flushSync(() => api.show({ reasoning: first, calls: calls.slice(0, 2), text })); await frames(400);
    if (scrolledUp) { render(true); await frames(300); }
    const before = states(); const height = rows()[0]?.offsetHeight; await shot('min-1-folded');
    const openMove = await click(); const opened = states(); await shot('min-2-open');
    const closeMove = await click(); const closed = states(); const closedHeight = rows()[0]?.offsetHeight; await shot('min-3-closed');
    flushSync(() => api.show({ reasoning: first, calls: calls.slice(0, 2), text, saved: true })); await frames(500);
    const saved = states(); await shot('min-4-saved');
    const savedOpenMove = await click(); const reopened = states();
    const savedCloseMove = await click(); const reclosed = states();
    const checks = {
      opens: before === 'false' && opened === 'true',
      foldsBackToTheSameCard: closed === 'false' && closedHeight === height,
      staysAfterSave: saved === 'false',
      reopens: reopened === 'true' && reclosed === 'false',
      // While the reply is written, StreamingHeightLock holds any fold for 300 ms first.
      holdsPlace: closeMove.off <= 1 && (!scrolledUp || closeMove.moved <= 1)
        && [openMove, savedOpenMove, savedCloseMove].every(move => move.moved <= 1),
    };
    return { name: 'min', scrolledUp, ok: Object.values(checks).every(Boolean), checks, openMove, closeMove, savedOpenMove, savedCloseMove };
  } finally { sampler.dispose(); flushSync(() => root.unmount()); client.clear(); host.remove(); }
}

export async function verifyThoughtMarker() {
  const results = [await minScenario(false), await minScenario(true), await scenario(false), await scenario(true)];
  return { ok: results.every(result => result.ok), results };
}
