// TASK-3957: the first thought ends in the same update that brings the first tool
// card. It must stay open to be read, and nothing already on screen may drop.
// Isolated fixture: the real reply and scroll lock; no bot turns or writes.
// await (await import('/src/app/chat/viewport/firstThoughtStays.browser.tsx')).verifyFirstThoughtStays()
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
const thought = Array.from({ length: 6 }, (_, i) => `Thought line ${i + 1} of a synthetic reply.`).join('\n\n');
const call: ToolActivityCall = {
  key: 'first', toolUseId: 'first', callId: 'first', turnId: 'thought-turn', messageId: 'thought', createdAt: '2026-11-01T15:00:00Z',
  index: 0, iteration: 1, name: 'Bash', arguments: { command: 'date' }, result: null, status: 'pending',
  textOffset: 0, reasoningOffset: thought.length,
};

type View = { reasoning: string; calls: ToolActivityCall[] };
type Api = { container: HTMLDivElement; show: (view: View) => void };
function Fixture({ expose }: { expose: (api: Api) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [view, show] = useState<View>({ reasoning: '', calls: [] });
  const controller = useChatScrollLock({ scrollContainerRef: ref, liveTurn: true });
  useLayoutEffect(() => { expose({ container: ref.current!, show }); controller.restoreLockedAnchor(); }, [expose, controller]);
  return <div ref={ref} onScroll={controller.handleScroll} style={{ height: 700, overflowY: 'auto', overflowAnchor: 'none', position: 'relative' }}>
    <div><div data-chat-natural-content style={NATURAL_CONTENT_STYLE}>
      {Array.from({ length: 15 }, (_, i) => <div key={i} data-msg-id={`h${i}`} data-scroll-anchor={`h${i}`} style={{ height: 100 }}>History {i}</div>)}
      <div data-msg-id="live" data-msg-key="live"><StreamingHeightLock active>
        <AssistantTurn scrollKey="live:fixture" content="" reasoning={view.reasoning} calls={view.calls} streaming showTyping={false}
          botId="fixture" author={author} palette={null} />
      </StreamingHeightLock></div>
    </div></div>
  </div>;
}

export async function verifyFirstThoughtStays() {
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;inset:0 auto auto 0;width:${window.innerWidth}px;z-index:2147483647;background:#0f172a;color:white;`;
  document.body.append(host);
  const client = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
  const root = createRoot(host);
  let api!: Api;
  flushSync(() => root.render(<QueryClientProvider client={client}><ToolCardExpansionMemory>
    <Fixture expose={value => { api = value; }} /></ToolCardExpansionMemory></QueryClientProvider>));
  const sampler = createLayoutFrameSampler();
  const pane = () => host.querySelector<HTMLElement>('[data-scroll-anchor^="tool:thought:"]');
  const reader = () => host.querySelector<HTMLElement>('[data-msg-id="h14"]')!.getBoundingClientRect().top;
  const frames = async (ms: number, each?: () => void) => {
    const end = performance.now() + ms;
    do { await sampler.next(); each?.(); } while (performance.now() < end);
  };
  try {
    await frames(100);
    flushSync(() => api.show({ reasoning: thought, calls: [] }));
    await frames(500);
    const before = pane();
    const open = before?.offsetHeight ?? 0;
    let last = reader(); let dropped = 0; let shortest = open;
    flushSync(() => api.show({ reasoning: thought, calls: [call] }));
    // Past StreamingHeightLock's settle, where a lost thought pulls the page down.
    await frames(1000, () => {
      const at = reader();
      dropped = Math.max(dropped, at - last); last = at;
      shortest = Math.min(shortest, pane()?.offsetHeight ?? 0);
    });
    const checks = {
      thoughtWasOpen: open > 100,
      cardArrived: !!host.querySelector('[data-scroll-anchor="tool:first"]'),
      sameThought: !!before && pane() === before,
      staysOpen: shortest >= open - 1,
      nothingDrops: dropped <= 1,
    };
    return { ok: Object.values(checks).every(Boolean), checks, open, shortest, dropped };
  } finally { sampler.dispose(); flushSync(() => root.unmount()); client.clear(); host.remove(); }
}
