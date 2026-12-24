// TASK-3962: several page-high thoughts in one live reply. A read thought folds only
// once it is above the visible area, and that fold moves nothing on screen.
// Isolated fixture: the real reply and scroll lock; no bot turns or writes.
// await (await import('/src/app/chat/viewport/offscreenThoughts.browser.tsx')).verifyOffscreenThoughts()
import React, { useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AssistantTurn } from '../AssistantTurn';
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
const PANE_HEIGHT = 700;
const thought = (name: string) => Array.from({ length: 30 }, (_, i) => `${name} line ${i + 1} of a synthetic reply.`).join('\n\n');
const thoughts = ['First', 'Second', 'Third', 'Fourth'].map(thought);
const reasoningAfter = (count: number) => thoughts.slice(0, count).join('');
const call = (index: number, running: boolean): ToolActivityCall => ({
  key: `c${index}`, toolUseId: `c${index}`, callId: `c${index}`, turnId: 'offscreen-turn', messageId: 'offscreen', createdAt: '2026-11-01T15:00:00Z',
  index, iteration: index + 1, name: 'Read', arguments: { file_path: `/fixture/${index}.ts` }, result: running ? null : 'ok', status: running ? 'pending' : 'completed',
  textOffset: 0, reasoningOffset: reasoningAfter(index + 1).length,
});
/** `count` thoughts, each followed by its card; the last card is still running. */
const step = (count: number): View => ({
  reasoning: reasoningAfter(count), calls: Array.from({ length: count }, (_, i) => call(i, i === count - 1)),
});

type View = { reasoning: string; calls: ToolActivityCall[] };
type Api = { container: HTMLDivElement; show: (view: View) => void; lock: () => void };
function Fixture({ expose, turn }: { expose: (api: Api) => void; turn: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [view, show] = useState<View>({ reasoning: '', calls: [] });
  const controller = useChatScrollLock({ scrollContainerRef: ref, liveTurn: true });
  useLayoutEffect(() => { expose({ container: ref.current!, show, lock: controller.lock }); controller.restoreLockedAnchor(); }, [expose, controller]);
  return <div ref={ref} onScroll={controller.handleScroll} onWheelCapture={controller.noteUserScrollIntent}
    style={{ height: PANE_HEIGHT, overflowY: 'auto', overflowAnchor: 'none', position: 'relative' }}>
    <div><div data-chat-natural-content style={NATURAL_CONTENT_STYLE}>
      {Array.from({ length: 10 }, (_, i) => <div key={i} data-msg-id={`h${i}`} data-scroll-anchor={`h${i}`} style={{ height: 100 }}>History {i}</div>)}
      <div data-msg-id="live" data-msg-key="live"><StreamingHeightLock active>
        <AssistantTurn scrollKey={`live:${turn}`} content="" reasoning={view.reasoning} calls={view.calls}
          streaming showTyping={false} botId="fixture" author={author} palette={null} />
      </StreamingHeightLock></div>
    </div></div>
  </div>;
}

let turns = 0;
async function scenario(scrolledUp: boolean) {
  const turn = `offscreen-${Date.now()}-${turns++}`;
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${window.innerWidth}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  flushSync(() => root.render(<QueryClientProvider client={client}><ToolCardExpansionMemory>
    <Fixture turn={turn} expose={value => { api = value; }} /></ToolCardExpansionMemory></QueryClientProvider>));
  const sampler = createLayoutFrameSampler();
  const card = (index: number) => host.querySelector<HTMLElement>(`[data-scroll-anchor="tool:c${index}"]`)!;
  const panes = () => [...host.querySelectorAll<HTMLElement>('[data-scroll-anchor^="tool:thought:"]')];
  const heights = () => panes().map(pane => Math.round(pane.getBoundingClientRect().height));
  const folded = () => panes().map(pane => !!pane.querySelector('[data-thought-row="marker"]'));
  const show = (view: View) => flushSync(() => api.show(view));
  /** Write thought `count`, then start the card that follows it. */
  const write = async (count: number) => {
    show({ ...step(count), calls: step(count).calls.slice(0, -1) }); await wait(300);
    show(step(count));
  };
  // The furthest the watched edge strays from where it was when the watch began.
  const watch = async (el: HTMLElement, ms: number, until?: () => boolean, edge: 'top' | 'bottom' = 'top') => {
    const start = el.getBoundingClientRect()[edge]; const end = performance.now() + ms;
    let moved = 0;
    while (performance.now() < end) {
      await sampler.next();
      moved = Math.max(moved, Math.abs(el.getBoundingClientRect()[edge] - start));
      if (until?.()) break;
    }
    return moved;
  };
  const wait = (ms: number) => watch(host, ms);
  try {
    await write(1); await wait(600);
    await write(2); await wait(1500);
    await write(3); await wait(1800); // the running card opens its own preview after 1 s
    const pageHigh = heights().every(height => height > PANE_HEIGHT);
    let reader = card(2);
    if (scrolledUp) {
      // Inside the reply: the first thought is above, the second is being read.
      api.container.scrollTop += panes()[0].getBoundingClientRect().bottom - api.container.getBoundingClientRect().top + 4;
      api.lock();
      reader = card(0);
      await wait(500);
    }
    const expected = scrolledUp ? 1 : 2;
    const foldMoved = await watch(reader, 20_000, () => folded().filter(Boolean).length >= expected);
    // Past the reading time of every thought, and past the room's own settling.
    const restMoved = await watch(reader, 6000);
    const inView = folded();
    let leaveMoved = 0; let afterLeaving = inView;
    if (!scrolledUp) {
      // New output pushes the third thought off the top, so it folds there.
      await write(4);
      // Its bottom edge: opening its preview grows this card upward meanwhile.
      leaveMoved = await watch(card(3), 2500, undefined, 'bottom');
      afterLeaving = folded();
    }
    const checks = {
      pageHigh,
      offscreenThoughtsFold: inView.slice(0, expected).every(Boolean),
      thoughtInViewStaysOpen: !inView[expected],
      foldMovesNothing: foldMoved <= 1,
      nothingSettlesAfter: restMoved <= 1,
      foldsAfterLeavingView: scrolledUp || (afterLeaving[2] === true && !afterLeaving[3]),
      leavingMovesNothing: leaveMoved <= 1,
      stillFollowing: scrolledUp || api.container.scrollHeight - api.container.clientHeight - api.container.scrollTop <= 1,
    };
    return { ok: Object.values(checks).every(Boolean), scrolledUp, checks, foldMoved, restMoved, leaveMoved, inView, afterLeaving, heights: heights() };
  } finally { sampler.dispose(); flushSync(() => root.unmount()); client.clear(); host.remove(); }
}

export async function verifyOffscreenThoughts() {
  const results = [await scenario(false), await scenario(true)];
  return { ok: results.every(result => result.ok), results };
}
